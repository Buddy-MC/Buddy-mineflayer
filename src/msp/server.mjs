// SPDX-License-Identifier: LGPL-3.0-only
// Ported from buddy-api/common/src/main/java/com/buddymc/buddy/msp/MspServer.java.

import net from 'node:net';
import { MspConnection } from './connection.mjs';
import { T, makeSignal, withPath, withPayload, withReqid, withTarget } from './signal.mjs';
import { validNodeId } from './config.mjs';

export class MspServer {
  constructor({ config, manifest, handler, listener, log }) {
    this.config = config;
    this.manifest = manifest;
    this.handler = handler;
    this.listener = listener;
    this.log = log;
    this.nodeId = config.node_id;
    this.maxFrameBytes = config.max_frame_bytes;
    this.connections = new Map();
    this.netServer = null;
    this.heartbeat = null;
    this.stopped = false;
    this.endpoint = null;
  }

  allowsPeer(peerId) {
    if (!validNodeId(peerId) || peerId === this.nodeId) return false;
    return this.config.allow_peers.length === 0 || this.config.allow_peers.includes(peerId);
  }

  manifestJson() {
    return this.manifest;
  }

  async start() {
    await new Promise((resolve, reject) => {
      const server = net.createServer((socket) => {
        new MspConnection(this, socket, false).start();
      });
      server.once('error', reject);
      server.listen(this.config.port, this.config.host, () => {
        server.removeListener('error', reject);
        server.on('error', (bad) => this.log?.warn(`msp listener error: ${bad.message}`));
        resolve();
      });
      this.netServer = server;
    });
    const address = this.netServer.address();
    let advertised = this.config.host;
    if (!advertised || advertised === '0.0.0.0' || advertised === '::') advertised = '127.0.0.1';
    this.endpoint = { host: advertised, port: address.port };
    this.heartbeat = setInterval(() => this.beat(), 5000);
    this.heartbeat.unref?.();
  }

  async dial(peerId, host, port) {
    if (this.stopped || this.connections.has(peerId)) return;
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => socket.destroy(), 5000);
    timer.unref?.();
    socket.once('error', () => {
      clearTimeout(timer);
      socket.destroy();
    });
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.setNoDelay(true);
      new MspConnection(this, socket, true).start();
    });
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    try {
      this.netServer?.close();
    } catch {
      // already closed
    }
    for (const conn of [...this.connections.values()]) conn.close();
    this.connections.clear();
  }

  finishHandshake(conn, peerId, peerManifest, outbound) {
    if (!this.allowsPeer(peerId)) return false;
    const existing = this.connections.get(peerId);
    if (existing == null) {
      this.register(conn, peerId, peerManifest);
      return true;
    }
    if (existing === conn) {
      conn.setPeerManifest(peerManifest);
      return true;
    }
    const canonicalOutbound = this.nodeId < peerId;
    if (outbound === canonicalOutbound) {
      this.connections.delete(peerId);
      existing.close();
      this.register(conn, peerId, peerManifest);
      return true;
    }
    conn.close();
    return false;
  }

  registerTentative(conn, peerId) {
    if (!this.allowsPeer(peerId)) return;
    if (!this.connections.has(peerId)) this.register(conn, peerId, {});
  }

  register(conn, peerId, peerManifest) {
    conn.setPeer(peerId, peerManifest);
    this.connections.set(peerId, conn);
    this.listener?.peerUp(conn);
  }

  connectionClosed(conn) {
    const peerId = conn.peerId;
    if (peerId != null) this.connections.delete(peerId);
    this.listener?.peerDown(conn);
  }

  async dispatch(conn, signal) {
    if (signal.target != null && signal.target !== this.nodeId) return;
    switch (signal.type) {
      case T.TOOL_CALL: {
        const reqid = signal.reqid;
        const payload = signal.payload ?? {};
        const tool = typeof payload.tool === 'string' ? payload.tool : null;
        const args = payload.args != null && typeof payload.args === 'object' && !Array.isArray(payload.args)
          ? payload.args : {};
        let answer;
        try {
          if (tool == null || tool.trim() === '') throw new Error('missing tool');
          const result = await this.handler(tool, args, conn);
          answer = { content: [], structuredContent: result ?? null };
        } catch (bad) {
          answer = { content: [], error: bad?.message ?? String(bad) };
        }
        conn.send(withPayload(withReqid(withTarget(makeSignal(T.TOOL_RESULT, this.nodeId), conn.peerId), reqid), answer));
        return;
      }
      case T.PING:
        conn.send(withTarget(makeSignal(T.PONG, this.nodeId), conn.peerId));
        return;
      case T.PONG:
        return;
      case T.MANIFEST_UPDATE:
        if (signal.payload?.manifest != null && typeof signal.payload.manifest === 'object') {
          conn.setPeerManifest(signal.payload.manifest);
        }
        return;
      case T.SIGNAL:
        return;
      case T.TOOL_RESULT:
      case T.ERROR:
        return;
      case T.HELLO:
      case T.ACK:
        conn.send(withPayload(withReqid(withTarget(makeSignal(T.ERROR, this.nodeId), conn.peerId), signal.reqid),
          error(-32600, `unexpected ${signal.type}`)));
        return;
      default:
        conn.send(withPayload(withReqid(withTarget(makeSignal(T.ERROR, this.nodeId), conn.peerId), signal.reqid),
          error(-32600, `unknown signal type: ${signal.type}`)));
    }
  }

  beat() {
    if (this.stopped) return;
    const now = Date.now();
    for (const conn of [...this.connections.values()]) {
      if (now - conn.lastSeen > 45000) {
        conn.close();
        continue;
      }
      if (now - conn.lastPing > 15000) {
        conn.markPing();
        conn.send(withTarget(makeSignal(T.PING, this.nodeId), conn.peerId));
      }
    }
  }

  publish(path, payload) {
    this.sendToAll(withPayload(withPath(makeSignal(T.SIGNAL, this.nodeId), path), payload));
  }

  sendToAll(signal) {
    for (const conn of [...this.connections.values()]) conn.send(signal);
  }

  sendTo(peerId, signal) {
    const conn = this.connections.get(peerId);
    return conn != null && conn.send(signal);
  }

  peers() {
    return [...this.connections.keys()];
  }

  connected(peerId) {
    return this.connections.has(peerId);
  }

  hasPeers() {
    return this.connections.size > 0;
  }

  connection(peerId) {
    return this.connections.get(peerId);
  }
}

function error(code, message) {
  return { code, message };
}
