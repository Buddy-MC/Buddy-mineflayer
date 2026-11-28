// SPDX-License-Identifier: LGPL-3.0-only
// Ported from buddy-api/common/src/main/java/com/buddymc/buddy/msp/MspPublisher.java.

/** Serializes signal emission; publishing never does socket I/O inline. */
export class Publisher {
  constructor(server, log) {
    this.server = server;
    this.log = log;
    this.tail = Promise.resolve();
    this.closed = false;
  }

  publish(path, payload) {
    if (this.closed) return;
    this.tail = this.tail.then(() => {
      if (!this.closed) this.server.publish(path, payload ?? {});
    }).catch((bad) => {
      this.log?.warn(`publish ${path} failed: ${bad.message}`);
    });
  }

  close() {
    this.closed = true;
  }
}
