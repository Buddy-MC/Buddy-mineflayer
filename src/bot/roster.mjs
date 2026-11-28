// SPDX-License-Identifier: LGPL-3.0-only
// Part of Buddy (https://github.com/Buddy-MC/Buddy).

import { EventEmitter } from 'node:events';
import { BuddyBody } from './buddy.mjs';

const NAME = /^[A-Za-z0-9_]{3,16}$/;

/** Every live mineflayer body on this node, keyed by companion id and username. */
export class BuddyRoster extends EventEmitter {
  constructor({ config, log }) {
    super();
    this.config = config;
    this.log = log;
    this.bodies = new Map();
    this.byUsername = new Map();
    this.specs = new Map();
    this.spawns = new Map();
    this.reconnectTimers = new Map();
    this.attempts = new Map();
    this.stopping = false;
  }

  startConfigured() {
    for (const raw of this.config.buddies) {
      const spec = normalizeSpec(raw, this.config);
      if (!spec) continue;
      this.spawn(spec).then(
        (body) => this.log?.info(`${body.name} is online`),
        (bad) => {
          this.log?.warn(`could not start ${spec.name}: ${bad.message}`);
          this.scheduleReconnect(spec);
        },
      );
    }
  }

  async spawn(rawSpec) {
    const spec = normalizeSpec(rawSpec, this.config);
    if (!spec) throw new Error('a buddy needs a name and a username');
    const key = spec.username.toLowerCase();
    if (this.byUsername.has(key) || this.spawns.has(key)) {
      throw new Error(`a buddy named ${spec.username} is already on this node`);
    }
    const previous = this.reconnectTimers.get(key);
    if (previous) {
      clearTimeout(previous);
      this.reconnectTimers.delete(key);
    }
    this.specs.set(key, spec);
    const body = new BuddyBody({ spec, config: this.config, log: this.log });
    this.spawns.set(key, body);

    body.on('up', () => {
      this.spawns.delete(key);
      this.attempts.delete(key);
      this.register(body);
      this.emit('up', body);
    });
    body.on('down', (event) => {
      this.unregister(body);
      this.emit('down', event);
      if (!this.stopping && !body.deleted) this.scheduleReconnect(spec);
    });
    body.on('chat', (event) => this.emit('chat', event));
    body.on('event', (event) => this.emit('event', event));
    body.on('failure', (bad) => this.log?.warn(`${body.name}: ${bad.message}`));

    try {
      await body.start();
      return body;
    } catch (bad) {
      this.spawns.delete(key);
      this.unregister(body);
      if (!this.stopping && this.config.reconnect && spec.reconnect !== false) this.scheduleReconnect(spec);
      throw bad;
    }
  }

  register(body) {
    if (!body.id) return;
    this.bodies.set(body.id, body);
    this.byUsername.set(body.username.toLowerCase(), body);
    this.byUsername.set(body.spec.name.toLowerCase(), body);
  }

  unregister(body) {
    if (body.id) this.bodies.delete(body.id);
    const username = String(body.username).toLowerCase();
    if (this.byUsername.get(username) === body) this.byUsername.delete(username);
    const display = String(body.spec.name).toLowerCase();
    if (this.byUsername.get(display) === body) this.byUsername.delete(display);
  }

  scheduleReconnect(spec) {
    if (this.stopping || !this.config.reconnect || spec.reconnect === false) return;
    const key = spec.username.toLowerCase();
    if (this.reconnectTimers.has(key)) return;
    const attempts = this.attempts.get(key) ?? 0;
    const delay = Math.min(60000, 2000 * (2 ** attempts));
    this.attempts.set(key, attempts + 1);
    this.log?.info(`reconnecting ${spec.username} in ${Math.round(delay / 1000)} s`);
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(key);
      if (this.stopping) return;
      this.spawn(spec).catch((bad) => {
        this.log?.warn(`reconnect ${spec.username} failed: ${bad.message}`);
        this.scheduleReconnect(spec);
      });
    }, delay);
    timer.unref?.();
    this.reconnectTimers.set(key, timer);
  }

  remove(ref) {
    const body = this.find(ref);
    const key = body ? body.username.toLowerCase() : String(ref).toLowerCase();
    const timer = this.reconnectTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.reconnectTimers.delete(key);
    }
    this.attempts.delete(key);
    this.specs.delete(key);
    if (body) {
      body.deleted = true;
      body.stop();
      this.unregister(body);
      this.spawns.delete(key);
      this.emit('down', { body, reason: 'deleted by the external brain', deleted: true });
      return true;
    }
    return false;
  }

  find(ref) {
    if (ref == null) return null;
    const word = String(ref);
    if (this.bodies.has(word)) return this.bodies.get(word);
    const byName = this.byUsername.get(word.toLowerCase());
    if (byName) return byName;
    for (const body of this.bodies.values()) {
      if (body.name.toLowerCase() === word.toLowerCase()) return body;
    }
    return null;
  }

  byId(id) {
    return this.bodies.get(id) ?? null;
  }

  companions() {
    return [...this.bodies.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  stop() {
    this.stopping = true;
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    for (const body of [...this.bodies.values()]) {
      body.deleted = true;
      body.stop();
    }
    this.bodies.clear();
    this.byUsername.clear();
    this.specs.clear();
    this.spawns.clear();
  }
}

export function normalizeSpec(raw, config) {
  if (!raw) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const username = typeof raw.username === 'string' && raw.username.trim() ? raw.username.trim() : name;
  if (!name && !username) return null;
  const auth = raw.auth === 'microsoft' || raw.auth === 'offline' ? raw.auth : config.server.auth;
  if (auth === 'offline' && !NAME.test(username)) {
    throw new Error(`offline username "${username}" must be 3-16 letters, digits or underscore`);
  }
  if (auth === 'microsoft' && (username.length < 3 || !username.includes('@'))) {
    throw new Error(`microsoft username "${username}" must be the account email`);
  }
  if (name && !NAME.test(name)) {
    throw new Error(`name "${name}" must be 3-16 letters, digits or underscore`);
  }
  return {
    name: name || username,
    username,
    auth,
    owner: typeof raw.owner === 'string' ? raw.owner : config.owner,
    reconnect: raw.reconnect !== false,
  };
}
