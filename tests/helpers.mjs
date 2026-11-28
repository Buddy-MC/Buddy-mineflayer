import net from 'node:net';
import { EventEmitter } from 'node:events';
import { FrameDecoder, encodeFrame } from '../src/msp/codec.mjs';
import { T, makeSignal, withPayload, withReqid } from '../src/msp/signal.mjs';

export class RawPeer {
  constructor(socket) {
    this.socket = socket;
    this.decoder = new FrameDecoder(16 * 1024 * 1024);
    this.queue = [];
    this.waiters = [];
    socket.on('data', (chunk) => {
      for (const signal of this.decoder.push(chunk)) this.push(signal);
    });
    socket.on('error', () => {});
  }

  static connect(port, host = '127.0.0.1') {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host, port }, () => resolve(new RawPeer(socket)));
      socket.once('error', reject);
    });
  }

  push(signal) {
    const index = this.waiters.findIndex((waiter) => {
      try {
        return waiter.filter(signal);
      } catch {
        return false;
      }
    });
    if (index >= 0) {
      const [waiter] = this.waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(signal);
    } else {
      this.queue.push(signal);
    }
  }

  next(filter = () => true, timeoutMs = 3000) {
    const index = this.queue.findIndex((signal) => {
      try {
        return filter(signal);
      } catch {
        return false;
      }
    });
    if (index >= 0) return Promise.resolve(this.queue.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = { filter, resolve };
      waiter.timer = setTimeout(() => {
        const at = this.waiters.indexOf(waiter);
        if (at >= 0) this.waiters.splice(at, 1);
        reject(new Error('timed out waiting for an MSP signal'));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  send(signal) {
    this.socket.write(encodeFrame(signal));
  }

  close() {
    this.socket.destroy();
  }
}

export async function handshake(peer, id, manifest = {}) {
  peer.send(withPayload(makeSignal(T.HELLO, id), { manifest }));
  return peer.next((signal) => signal.type === T.ACK, 3000);
}

let nextReqid = 0;

export async function call(peer, tool, args = {}, timeoutMs = 5000) {
  const reqid = `test-${++nextReqid}`;
  peer.send(withPayload(withReqid(makeSignal(T.TOOL_CALL, 'brain'), reqid), { tool, args }));
  const result = await peer.next((signal) => signal.type === T.TOOL_RESULT && signal.reqid === reqid, timeoutMs);
  return result.payload;
}

export class FakeRoster extends EventEmitter {
  constructor() {
    super();
    this.bodies = new Map();
  }

  add(body) {
    this.bodies.set(body.id, body);
  }

  companions() {
    return [...this.bodies.values()];
  }

  byId(id) {
    return this.bodies.get(id) ?? null;
  }
}

export class FakeBody {
  constructor({ id, name }) {
    this.id = id;
    this.name = name;
    this.username = name;
    this.spec = { name };
    this.calls = [];
    this.spoken = null;
  }

  async invoke(tool, args, ctx) {
    this.calls.push({ tool, args });
    if (args?.code === 'slow') {
      return new Promise((resolve, reject) => {
        const abort = () => reject(Object.assign(new Error('interrupted'), { name: 'AbortError' }));
        if (ctx.signal.aborted) abort();
        else ctx.signal.addEventListener('abort', abort, { once: true });
      });
    }
    return { success: true, message: 'ok · 0 calls · 0.0 s' };
  }

  cancel() {
    this.cancelled = true;
  }

  runtimeState() {
    return 'pos=(0.0, 64.0, 0.0) hp=20 food=20';
  }

  say(text) {
    this.spoken = text;
    return true;
  }
}
