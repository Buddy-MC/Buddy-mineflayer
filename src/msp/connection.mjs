// SPDX-License-Identifier: LGPL-3.0-only
// Ported from buddy-api/common/src/main/java/com/buddymc/buddy/msp/MspConnection.java.

import { FrameDecoder, encodeFrame } from './codec.mjs';
import { T, makeSignal, withPayload, withTarget } from './signal.mjs';
import { validNodeId } from './config.mjs';

const HANDSHAKE_MS = 10000;
const MAX_PRE_ACK_FRAMES = 64;

export class MspConnection {
  constructor(server, socket, outbound) {
    this.server = server;
    this.socket = socket;
    this.outbound = outbound;
    this.decoder = new FrameDecoder(server.maxFrameBytes);
    this.closed = false;
    this.handshaked = false;
    this.preAckFrames = 0;
    this.peerId = null;
    this.peerManifest = {};
    this.lastSeen = Date.now();
    this.lastPing = Date.now();
    this.log = server.log;
  }

  start() {
    this.socket.setNoDelay(true);
    this.socket.on('data', (chunk) => this.onData(chunk));
    this.socket.on('error', (bad) => {
      this.log?.warn(`socket error${this.peerId ? ` for ${this.peerId}` : ''}: ${bad.message}`);
      this.close();
    });
    this.socket.on('close', () => this.close());
    this.socket.on('end', () => this.close());
    this.socket.setTimeout(HANDSHAKE_MS, () => {
      if (!this.handshaked) this.close();
    });
    if (this.outbound) {
      this.send(withPayload(makeSignal(T.HELLO, this.server.nodeId), {
        manifest: this.server.manifestJson(),
      }));
    }
  }

  isOpen() {
    return !this.closed && this.peerId != null;
  }

  markPing() {
    this.lastPing = Date.now();
  }

  setPeer(peerId, manifest) {
    this.peerId = peerId;
    this.peerManifest = manifest ?? {};
  }

  setPeerManifest(manifest) {
    this.peerManifest = manifest ?? {};
  }

  send(signal) {
    if (this.closed) return false;
    let frame;
    try {
      frame = encodeFrame(signal);
    } catch {
      return false;
    }
    try {
      this.socket.write(frame);
      return true;
    } catch {
      this.close();
      return false;
    }
  }

  onData(chunk) {
    if (this.closed) return;
    let signals;
    try {
      signals = this.decoder.push(chunk);
    } catch (bad) {
      this.log?.warn(`closing ${this.peerId ?? 'peer'}: ${bad.message}`);
      this.close();
      return;
    }
    for (const signal of signals) {
      if (this.closed) return;
      this.lastSeen = Date.now();
      this.handle(signal);
    }
  }

  handle(signal) {
    if (!this.handshaked) {
      if (this.outbound) {
        if (signal.type === T.ACK) {
          this.acceptAck(signal);
          return;
        }
        this.preAckFrames += 1;
        if (this.preAckFrames > MAX_PRE_ACK_FRAMES) {
          this.close();
          return;
        }
        const id = signal.source;
        if (validNodeId(id) && id !== this.server.nodeId && this.server.allowsPeer(id)) {
          this.server.registerTentative(this, id);
          this.server.dispatch(this, signal);
        }
        return;
      }

      if (signal.type !== T.HELLO) {
        this.close();
        return;
      }
      const id = signal.source;
      if (!this.server.allowsPeer(id) || !validNodeId(id) || id === this.server.nodeId) {
        this.close();
        return;
      }
      const manifest = manifestOf(signal);
      if (!this.server.finishHandshake(this, id, manifest, false)) {
        this.close();
        return;
      }
      this.handshaked = true;
      this.socket.setTimeout(0);
      this.send(withPayload(withTarget(makeSignal(T.ACK, this.server.nodeId), id), {
        manifest: this.server.manifestJson(),
      }));
      return;
    }

    this.server.dispatch(this, signal);
  }

  acceptAck(signal) {
    const id = signal.source;
    if (!this.server.allowsPeer(id) || !validNodeId(id) || id === this.server.nodeId) {
      this.close();
      return;
    }
    const manifest = manifestOf(signal);
    if (!this.server.finishHandshake(this, id, manifest, true)) {
      this.close();
      return;
    }
    this.handshaked = true;
    this.socket.setTimeout(0);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.destroy();
    } catch {
      // already gone
    }
    this.server.connectionClosed(this);
  }
}

function manifestOf(signal) {
  const manifest = signal.payload?.manifest;
  return manifest != null && typeof manifest === 'object' && !Array.isArray(manifest) ? manifest : {};
}
