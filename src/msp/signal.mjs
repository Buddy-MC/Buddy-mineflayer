// SPDX-License-Identifier: LGPL-3.0-only
// Ported from buddy-api/common/src/main/java/com/buddymc/buddy/msp/MspSignal.java.

/**
 * MSP's one envelope. Sending always writes the eight top-level fields (nulls
 * included); receiving keeps unknown top-level keys as `extras`.
 */
export const T = Object.freeze({
  HELLO: 'hello',
  ACK: 'ack',
  SIGNAL: 'signal',
  TOOL_CALL: 'tool_call',
  TOOL_RESULT: 'tool_result',
  MANIFEST_UPDATE: 'manifest_update',
  PING: 'ping',
  PONG: 'pong',
  ERROR: 'error',
});

const FIELDS = new Set([
  'type', 'source', 'pattern', 'target', 'path', 'reqid', 'payload', 'timestamp',
]);

export class MspProtocolError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MspProtocolError';
  }
}

export function makeSignal(type, source) {
  return {
    type,
    source,
    pattern: null,
    target: null,
    path: null,
    reqid: null,
    payload: {},
    timestamp: Date.now() / 1000,
    extras: {},
  };
}

export function withTarget(signal, target) {
  return { ...signal, target };
}

export function withPath(signal, path) {
  return { ...signal, path };
}

export function withReqid(signal, reqid) {
  return { ...signal, reqid };
}

export function withPayload(signal, payload) {
  return { ...signal, payload: payload == null ? {} : payload };
}

export function toJson(signal) {
  const out = {
    type: signal.type,
    source: signal.source,
    pattern: signal.pattern ?? null,
    target: signal.target ?? null,
    path: signal.path ?? null,
    reqid: signal.reqid ?? null,
    payload: signal.payload ?? {},
    timestamp: signal.timestamp ?? Date.now() / 1000,
  };
  for (const [key, value] of Object.entries(signal.extras ?? {})) {
    if (!Object.hasOwn(out, key)) out[key] = value;
  }
  return out;
}

function stringOrNull(value) {
  return typeof value === 'string' ? value : null;
}

export function fromJson(raw) {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MspProtocolError('signal must be a JSON object');
  }
  if (typeof raw.type !== 'string' || typeof raw.source !== 'string') {
    throw new MspProtocolError("signal needs string 'type' and 'source'");
  }
  const payload = raw.payload != null && typeof raw.payload === 'object' && !Array.isArray(raw.payload)
    ? raw.payload
    : {};
  const extras = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!FIELDS.has(key)) extras[key] = value;
  }
  return {
    type: raw.type,
    source: raw.source,
    pattern: stringOrNull(raw.pattern),
    target: stringOrNull(raw.target),
    path: stringOrNull(raw.path),
    reqid: stringOrNull(raw.reqid),
    payload,
    timestamp: typeof raw.timestamp === 'number' ? raw.timestamp : Date.now() / 1000,
    extras,
  };
}
