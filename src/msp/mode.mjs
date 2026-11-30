// SPDX-License-Identifier: LGPL-3.0-only
// Ported from buddy-api/common/src/main/java/com/buddymc/buddy/msp/MspMode.java.

import crypto from 'node:crypto';
import { buildManifest } from './manifest.mjs';
import { Discovery } from './discovery.mjs';
import { Presence } from './presence.mjs';
import { Publisher } from './publisher.mjs';
import { MspServer } from './server.mjs';
import { TaskQueue } from './tasks.mjs';
import { MspTools } from './tools.mjs';
import { loopsBack, validNodeId } from './config.mjs';

const SIGNALS = [
  { path: 'buddy.event', description: 'A chat line or a body event as it arrives.' },
  { path: 'buddy.task', description: 'Task lifecycle: started.' },
  { path: 'buddy.task.result', description: 'Terminal task result: done/failed/cancelled/stalled.' },
  { path: 'buddy.task.progress', description: 'Heartbeat, progress and runtime state while a task runs.' },
  { path: 'buddy.seat', description: 'A buddy came online or went offline.' },
  { path: 'buddy.node', description: 'Node liveness: peers, claims, running tasks, main-thread lag.' },
  { path: 'buddy.error', description: 'An internal MSP node problem.' },
];

/** The MSP node: config, claims, event pump, tasks, presence and discovery. */
export class MspMode {
  constructor({ config, roster, log }) {
    this.config = config;
    this.roster = roster;
    this.log = log;
    this.claims = new Map();
    this.tools = new MspTools(this);
    this.tasks = null;
    this.server = null;
    this.publisher = null;
    this.presence = null;
    this.discovery = null;
    this.running = false;
    this.snapshot = new Map();
    this.lastTick = Date.now();
    this.batchIds = 0;
    this.tickTimer = null;
    this.beatTimer = null;
  }

  async start() {
    if (!this.config.msp.enabled) {
      this.log?.info('MSP disabled; the bots still run but no external brain can drive them');
      return false;
    }
    if (!validNodeId(this.config.msp.node_id)) {
      throw new Error(`node_id "${this.config.msp.node_id}" must match ^[a-z0-9_-]+$`);
    }
    const manifest = buildManifest(this.tools.specs(), SIGNALS);
    this.server = new MspServer({
      config: this.config.msp,
      manifest,
      handler: (tool, args, conn) => this.tools.call(conn, tool, args),
      listener: {
        peerUp: (conn) => this.log?.info(`peer ${conn.peerId} connected`),
        peerDown: (conn) => {
          this.releaseAll(conn);
          this.log?.info(`peer ${conn.peerId ?? '?'} disconnected`);
        },
      },
      log: this.log,
    });
    this.publisher = new Publisher(this.server, this.log);
    this.tasks = new TaskQueue({
      bodyFor: (id) => this.roster.byId(id),
      publisher: this.publisher,
      nameOf: (id) => this.nameOf(id),
      stallAfterMs: this.config.msp.stall_after_ms,
      autoCancelMs: this.config.msp.auto_cancel_ms,
      log: this.log,
    });
    await this.server.start();
    this.presence = new Presence(this.config.msp.nodes_path, this.config.msp.node_id, this.log);
    this.presence.announce(this.server.endpoint.host, this.server.endpoint.port);
    this.discovery = new Discovery({
      nodesDir: this.config.msp.nodes_path,
      selfId: this.config.msp.node_id,
      allowPeers: this.config.msp.allow_peers,
      connected: (id) => this.server.connected(id),
      dial: (id, host, port) => this.server.dial(id, host, port),
      log: this.log,
    });
    this.discovery.start();
    this.running = true;
    this.lastTick = Date.now();
    this.tickTimer = setInterval(() => this.tick(), 1000);
    this.tickTimer.unref?.();
    this.beatTimer = setInterval(() => this.beat(), 5000);
    this.beatTimer.unref?.();
    this.roster.on('chat', (event) => this.onChat(event));
    this.roster.on('event', (event) => this.onBodyEvent(event));
    this.roster.on('down', (event) => this.onBodyDown(event));
    this.log?.info(`listening on ${this.server.endpoint.host}:${this.server.endpoint.port} (node ${this.config.msp.node_id})`);
    if (!loopsBack(this.config.msp.host) || this.config.msp.claim_token) {
      this.log?.warn(`MSP has no authentication; bound to ${this.config.msp.host}, claim token ${this.config.msp.claim_token ? 'on' : 'off'}`);
    }
    return true;
  }

  tick() {
    this.lastTick = Date.now();
    const now = new Map();
    for (const body of this.roster.companions()) now.set(body.id, body.name);
    for (const [id, name] of now) {
      if (!this.snapshot.has(id)) this.seat(id, name, 'online');
    }
    for (const [id, name] of this.snapshot) {
      if (!now.has(id)) this.seat(id, name, 'offline');
    }
    this.snapshot = now;
    // A claim belongs to the Brain connection, not to one TCP moment of the
    // bot. The bot may be kicked and reconnect with the same UUID; keep the
    // claim so its action channel resumes without a manual buddy_claim.
  }

  seat(companion, name, state) {
    this.publisher?.publish('buddy.seat', { companion, name: name ?? '', state });
  }

  beat() {
    if (!this.running) return;
    const now = Date.now();
    const claims = [...this.claims.entries()].map(([companion, claim]) => ({
      companion,
      name: this.nameOf(companion),
      by: claim.peer,
    }));
    const lag = now - this.lastTick;
    this.publisher?.publish('buddy.node', {
      peers: this.server?.peers() ?? [],
      claims,
      running_tasks: this.tasks?.running() ?? 0,
      main_thread_ms: lag,
      seat_ok: this.roster.companions().length > 0,
    });
    if (lag > 10000 && now - (this.lastStallSignal ?? 0) > 10000) {
      this.lastStallSignal = now;
      this.error('main_thread_stalled', `main thread has not ticked for ${lag} ms`);
    }
  }

  claim(conn, body, token) {
    if (!tokenMatches(token, this.config.msp.claim_token)) {
      throw new Error('claim token does not match');
    }
    if (!body || !this.roster.byId(body.id)) {
      throw new Error('no such live buddy on this node');
    }
    const peer = conn.peerId ?? '?';
    const existing = this.claims.get(body.id);
    if (existing && existing.holder !== conn) {
      throw new Error(`buddy already claimed by ${existing.peer}`);
    }
    if (!existing) {
      this.claims.set(body.id, { holder: conn, peer, since: Date.now() });
      this.log?.info(`${body.name} claimed by ${peer}`);
    }
    return { ok: true, companion: body.id, name: body.name };
  }

  release(conn, body) {
    if (!body) return;
    const existing = this.claims.get(body.id);
    if (!existing) return;
    if (existing.holder !== conn) throw new Error('buddy is claimed by another connection');
    this.claims.delete(body.id);
    if (this.config.msp.cancel_on_release && this.tasks?.runningFor(body.id) > 0) {
      this.tasks.cancelRunning(body.id);
    }
    this.log?.info(`${body.name} released by ${existing.peer}`);
  }

  releaseAll(conn) {
    for (const [companion, claim] of [...this.claims.entries()]) {
      if (claim.holder !== conn) continue;
      this.claims.delete(companion);
      if (this.config.msp.cancel_on_release && this.tasks?.runningFor(companion) > 0) {
        this.tasks.cancelRunning(companion);
      }
    }
  }

  claimedBy(conn, companion) {
    const claim = this.claims.get(companion);
    return claim != null && claim.holder === conn;
  }

  claimedByLabel(companion) {
    return this.claims.get(companion)?.peer ?? null;
  }

  companions() {
    return this.roster.companions();
  }

  nameOf(companion) {
    return this.roster.byId(companion)?.name ?? '';
  }

  onBodyDown(event) {
    const body = event?.body;
    if (!body) return;
    if (body.id) {
      // Keep the claim across a reconnect: the Brain still owns this body,
      // and the same account/UUID comes back. Explicit release/despawn and a
      // lost MSP peer still clear it.
      if (this.tasks?.runningFor(body.id) > 0) this.tasks.cancelRunning(body.id);
    }
  }

  onChat({ body, username, message }) {
    if (!body?.id || !this.claimedByAny(body.id)) return;
    const mode = this.config.chat;
    if (mode === 'off') return;
    const owner = this.config.owner && username.toLowerCase() === this.config.owner.toLowerCase();
    const mentioned = message.toLowerCase().includes(body.name.toLowerCase());
    if (mode === 'mention' && !owner && !mentioned) return;
    this.publisher?.publish('buddy.event', {
      companion: body.id,
      name: body.name,
      type: 'chat',
      text: `${username}: ${message}`,
      from: username,
      urgent: Boolean(owner && mentioned),
      ts: Date.now() / 1000,
    });
  }

  onBodyEvent({ body, type, text, urgent }) {
    if (!body?.id || !this.claimedByAny(body.id)) return;
    this.publisher?.publish('buddy.event', {
      companion: body.id,
      name: body.name,
      type,
      text,
      urgent: Boolean(urgent),
      ts: Date.now() / 1000,
    });
  }

  claimedByAny(companion) {
    return this.claims.has(companion);
  }

  error(kind, message) {
    this.publisher?.publish('buddy.error', { kind, message: message ?? '' });
    this.log?.warn(`${kind}: ${message}`);
  }

  shutdown() {
    this.running = false;
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.beatTimer) clearInterval(this.beatTimer);
    this.tasks?.stop();
    this.presence?.withdraw();
    this.discovery?.stop();
    this.server?.stop();
    this.publisher?.close();
    this.claims.clear();
  }
}

function tokenMatches(given, expected) {
  if (!expected) return true;
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
