// SPDX-License-Identifier: LGPL-3.0-only
// Ported from buddy-api/common/src/main/java/com/buddymc/buddy/msp/MspPresence.java.

import fs from 'node:fs/promises';
import path from 'node:path';

/** <nodesDir>/<nodeId>.json, renewed every 5 s, withdrawn on stop. */
export class Presence {
  constructor(nodesDir, nodeId, log) {
    this.nodesDir = nodesDir;
    this.nodeId = nodeId;
    this.log = log;
    this.host = null;
    this.port = 0;
    this.timer = null;
    this.stopped = false;
  }

  announce(host, port) {
    this.host = host;
    this.port = port;
    this.writeOnce();
    this.timer = setInterval(() => this.writeOnce(), 5000);
    this.timer.unref?.();
  }

  async writeOnce() {
    if (this.stopped || this.host == null) return;
    const decl = {
      node_id: this.nodeId,
      endpoint: {
        transport_type: 'tcp',
        address: { host: this.host, port: this.port },
      },
      timestamp: Date.now() / 1000,
    };
    const target = path.join(this.nodesDir, `${this.nodeId}.json`);
    const tmp = `${target}.tmp`;
    try {
      await fs.mkdir(this.nodesDir, { recursive: true });
      await fs.writeFile(tmp, JSON.stringify(decl), 'utf8');
      await fs.rename(tmp, target);
    } catch (bad) {
      this.log?.warn(`presence write failed: ${bad.message}`);
      await fs.rm(tmp, { force: true }).catch(() => {});
    }
  }

  withdraw() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    fs.rm(path.join(this.nodesDir, `${this.nodeId}.json`), { force: true }).catch(() => {});
  }
}
