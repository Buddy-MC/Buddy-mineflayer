// SPDX-License-Identifier: LGPL-3.0-only
// Node tool surface, ported from buddy-api/common/src/main/java/com/buddymc/buddy/msp/MspTools.java.

import crypto from 'node:crypto';
import { BODY_TOOL_SPECS } from '../body/toolspecs.mjs';
import { buildGuide } from '../lua/guide.mjs';

/** Same shape as the Brain's serverWorldKey(host, port, namespace). */
export function mineflayerWorldKey(host, port, namespace = '') {
  const h = String(host ?? '').trim().toLowerCase();
  const p = Number(port);
  const digest = crypto.createHash('sha256')
    .update(`${h}\0${p}\0${String(namespace ?? '').trim()}`)
    .digest('hex')
    .slice(0, 16);
  return `srv:${digest}`;
}

const obj = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const str = (description) => ({ type: 'string', description });
const int = (description, extra = {}) => ({ type: 'integer', description, ...extra });

function tool(name, description, inputSchema) {
  return { name, description, inputSchema };
}

export class MspTools {
  constructor(mode) {
    this.mode = mode;
  }

  specs() {
    return [
      tool('buddy_world', "Describe this Hand's world: stable world key, name, kind, capabilities and body-account model.", obj()),
      tool('buddy_list', 'List the live buddies and who has claimed them.', obj()),
      tool('buddy_claim', 'Claim a buddy for this connection before driving it.', obj({
        companion: str('Buddy id or name.'),
        token: str('Optional claim token.'),
      }, ['companion'])),
      tool('buddy_release', 'Release a buddy claimed by this connection.', obj({
        companion: str('Buddy id or name.'),
      }, ['companion'])),
      tool('buddy_tools', 'List the body tools a buddy can run.', obj()),
      tool('buddy_guide', 'Read the body/tool/API guide for a buddy.', obj({
        companion: str('Buddy id or name (optional; the guide is the same for every body).'),
      })),
      tool('buddy_state', "Read a buddy's current runtime state.", obj({
        companion: str('Buddy id or name.'),
      }, ['companion'])),
      tool('buddy_say', 'Make a buddy speak in game. Requires a claim.', obj({
        companion: str('Buddy id or name.'),
        text: str('What to say.'),
      }, ['companion', 'text'])),
      tool('buddy_bubble', 'Not available on a mineflayer body: there is no owner client to draw a head bubble.', obj({
        companion: str('Buddy id or name.'),
        text: str('Full text to show.'),
      }, ['companion'])),
      tool('buddy_think', 'Not available on a mineflayer body: there is no owner client to draw the thinking state.', obj({
        companion: str('Buddy id or name.'),
        thinking: { type: 'boolean', description: 'Thinking or not.' },
      }, ['companion'])),
      tool('buddy_create', 'Connect a new buddy (a mineflayer bot) by name.', obj({
        name: str('3-16 letters, digits or underscore.'),
      }, ['name'])),
      tool('buddy_despawn', 'Disconnect a buddy like a player logging out. The server keeps its playerdata.',
        obj({ companion: str('Buddy id or name.') }, ['companion'])),
      tool('buddy_delete', 'Disconnect a buddy permanently. Requires a claim.', obj({
        companion: str('Buddy id or name.'),
      }, ['companion'])),
      tool('buddy_call', 'Run a quick body tool and wait up to a few seconds. Long tools: use buddy_do.', obj({
        companion: str('Buddy id or name.'),
        tool: str('Body tool name: lua, skill, todo or memory.'),
        args: { type: 'object', description: 'Tool arguments.' },
        timeout_ms: int('Max wait; capped by the node.', { minimum: 100, maximum: 30000 }),
      }, ['companion', 'tool'])),
      tool('buddy_do', 'Submit a body tool asynchronously; returns a task id. Progress and completion arrive as buddy.task signals.', obj({
        companion: str('Buddy id or name.'),
        tool: str('Body tool name.'),
        args: { type: 'object', description: 'Tool arguments.' },
      }, ['companion', 'tool'])),
      tool('buddy_task', "Read one task's state and result.", obj({
        task_id: str('Task id from buddy_do / buddy_call.'),
      }, ['task_id'])),
      tool('buddy_tasks', 'List recent tasks, optionally for one buddy.', obj({
        companion: str('Buddy id or name.'),
        limit: int('How many (default 20).', { minimum: 1, maximum: 200 }),
      })),
      tool('buddy_wait', 'Wait for a task to finish, or return its running state.', obj({
        task_id: str('Task id.'),
        timeout_ms: int('Max wait in ms.', { minimum: 100, maximum: 120000 }),
      }, ['task_id'])),
      tool('buddy_cancel', 'Cancel a queued or running task.', obj({
        task_id: str('Task id.'),
      }, ['task_id'])),
    ];
  }

  async call(conn, name, args = {}) {
    switch (name) {
      case 'buddy_world':
        return this.world();
      case 'buddy_list':
        return this.list();
      case 'buddy_claim': {
        const body = this.resolve(required(args, 'companion'));
        return this.mode.claim(conn, body, optStr(args, 'token'));
      }
      case 'buddy_release': {
        const body = this.resolve(required(args, 'companion'));
        this.mode.release(conn, body);
        return { ok: true };
      }
      case 'buddy_tools':
        return { tools: BODY_TOOL_SPECS };
      case 'buddy_guide':
        return { text: buildGuide(this.mode.config) };
      case 'buddy_state': {
        const body = this.resolve(required(args, 'companion'));
        return { text: body.runtimeState() };
      }
      case 'buddy_say': {
        const body = this.requireClaim(conn, required(args, 'companion'));
        return { ok: Boolean(body.say(required(args, 'text'))) };
      }
      case 'buddy_bubble':
        return { ok: false, error: 'not available on a mineflayer body' };
      case 'buddy_think':
        return { ok: false, error: 'not available on a mineflayer body' };
      case 'buddy_create': {
        const name = required(args, 'name');
        const already = this.mode.roster.find(name);
        if (already) {
          return { ok: true, companion: already.id, name: already.name, existing: true };
        }
        if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) {
          throw new Error('name must be 3-16 letters, digits or underscore');
        }
        const known = this.mode.config.buddies.find((buddy) => (buddy.name || buddy.username) === name);
        const spec = known
          ? { name: known.name || name, username: known.username || name, auth: known.auth, owner: known.owner }
          : { name, username: name, auth: this.mode.config.server.auth, owner: this.mode.config.owner };
        const body = await this.mode.roster.spawn(spec);
        return { ok: true, companion: body.id, name: body.name };
      }
      case 'buddy_despawn': {
        const body = this.requireClaim(conn, required(args, 'companion'));
        return { ok: this.mode.roster.remove(body.id) };
      }
      case 'buddy_delete': {
        const body = this.requireClaim(conn, required(args, 'companion'));
        this.mode.release(conn, body);
        this.mode.roster.remove(body.id);
        return { ok: true };
      }
      case 'buddy_call': {
        const body = this.requireClaim(conn, required(args, 'companion'));
        const toolName = required(args, 'tool');
        const toolArgs = isObject(args.args) ? args.args : {};
        const wait = Math.min(
          Math.max(100, Math.min(30000, optInt(args, 'timeout_ms', this.mode.config.msp.sync_wait_ms))),
          this.mode.config.msp.sync_wait_ms,
        );
        const task = this.mode.tasks.submit(body.id, toolName, toolArgs);
        return this.mode.tasks.waitFor(task.id, wait);
      }
      case 'buddy_do': {
        const body = this.requireClaim(conn, required(args, 'companion'));
        const toolName = required(args, 'tool');
        const toolArgs = isObject(args.args) ? args.args : {};
        const task = this.mode.tasks.submit(body.id, toolName, toolArgs);
        return { task_id: task.id, companion: body.id, state: 'queued' };
      }
      case 'buddy_task':
        return this.mode.tasks.status(required(args, 'task_id'));
      case 'buddy_tasks': {
        const companion = optStr(args, 'companion');
        const body = companion ? this.resolve(companion) : null;
        const limit = optInt(args, 'limit', 20);
        return { tasks: this.mode.tasks.recent(body?.id ?? null, limit) };
      }
      case 'buddy_wait': {
        const timeout = Math.max(100, Math.min(120000, optInt(args, 'timeout_ms', 4000)));
        return this.mode.tasks.waitFor(required(args, 'task_id'), timeout);
      }
      case 'buddy_cancel':
        return this.mode.tasks.cancel(required(args, 'task_id'));
      default:
        throw new Error(`unknown tool: ${name}`);
    }
  }

  world() {
    const { server } = this.mode.config;
    return {
      connected: true,
      world_key: mineflayerWorldKey(server.host, server.port),
      display_name: `${server.host}:${server.port}`,
      kind: 'mineflayer',
      account_model: 'existing-account',
      persistence: 'server-playerdata',
      online: this.mode.companions().length,
      version: server.version,
      capabilities: [
        'status', 'scan', 'move', 'work', 'fight', 'inv', 'gear',
        'container', 'furnace', 'time', 'use', 'build', 'say',
      ],
    };
  }

  list() {
    const buddies = this.mode.companions().map((buddy) => {
      const out = { companion: buddy.id, name: buddy.name };
      const by = this.mode.claimedByLabel(buddy.id);
      if (by) out.claimed_by = by;
      return out;
    });
    return { buddies };
  }

  resolve(word) {
    if (typeof word !== 'string' || !word.trim()) throw new Error('companion is required');
    const matches = this.mode.companions().filter((body) => body.id === word
      || body.name.toLowerCase() === word.toLowerCase()
      || String(body.username).toLowerCase() === word.toLowerCase()
      || body.spec.name.toLowerCase() === word.toLowerCase());
    if (matches.length === 0) throw new Error(`no such buddy: ${word}`);
    if (matches.length > 1) throw new Error(`ambiguous buddy name: ${word}`);
    return this.mode.roster.byId(matches[0].id);
  }

  requireClaim(conn, word) {
    const body = this.resolve(word);
    if (!this.mode.claimedBy(conn, body.id)) {
      throw new Error('buddy is not claimed by this connection; call buddy_claim first');
    }
    return body;
  }
}

function required(args, key) {
  const value = optStr(args, key);
  if (value == null || value.trim() === '') throw new Error(`missing argument: ${key}`);
  return value;
}

function optStr(args, key) {
  const value = args?.[key];
  return typeof value === 'string' ? value : null;
}

function optInt(args, key, fallback) {
  const value = args?.[key];
  return Number.isFinite(value) ? Math.floor(value) : fallback;
}

function isObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}
