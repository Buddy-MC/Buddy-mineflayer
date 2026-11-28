// SPDX-License-Identifier: LGPL-3.0-only
// Ported from buddy-api/common/src/main/java/com/buddymc/buddy/msp/MspDiscovery.java.

import fs from 'node:fs/promises';
import path from 'node:path';

/** Scans the shared directory once a second; dials peers that are not connected yet. */
export class Discovery {
  constructor({ nodesDir, selfId, allowPeers, connected, dial, log }) {
    this.nodesDir = nodesDir;
    this.selfId = selfId;
    this.allowPeers = allowPeers ?? [];
    this.connected = connected;
    this.dial = dial;
    this.log = log;
    this.lastDial = new Map();
    this.timer = null;
    this.running = false;
  }

  start() {
    if (this.timer) return;
    this.running = true;
    this.timer = setInterval(() => this.scan(), 1000);
    this.timer.unref?.();
  }

  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async scan() {
    if (!this.running) return;
    let entries;
    try {
      entries = await fs.readdir(this.nodesDir);
    } catch {
      return;
    }
    const now = Date.now();
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      const file = path.join(this.nodesDir, entry);
      let decl;
      try {
        decl = JSON.parse(await fs.readFile(file, 'utf8'));
      } catch {
        continue;
      }
      const id = decl?.node_id;
      if (typeof id !== 'string' || id === this.selfId) continue;
      if (this.allowPeers.length > 0 && !this.allowPeers.includes(id)) continue;
      if (this.connected(id)) continue;
      const ts = decl.timestamp;
      if (typeof ts === 'number' && now - ts * 1000 > 30000) continue;
      const endpoint = decl.endpoint;
      if (!endpoint || endpoint.transport_type !== 'tcp' || !endpoint.address) continue;
      let host = endpoint.address.host;
      const port = endpoint.address.port;
      if (typeof host !== 'string' || !host.trim() || host === '0.0.0.0' || host === '::') host = '127.0.0.1';
      if (!Number.isInteger(port)) continue;
      const previous = this.lastDial.get(id) ?? 0;
      if (now - previous < 5000) continue;
      this.lastDial.set(id, now);
      this.log?.info(`discovered ${id} at ${host}:${port}; dialing`);
      try {
        this.dial(id, host, port);
      } catch (bad) {
        this.log?.warn(`dial ${id} failed: ${bad.message}`);
      }
    }
  }
}
