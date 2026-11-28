// SPDX-License-Identifier: LGPL-3.0-only
// Ported from buddy-api/common/src/main/java/com/buddymc/buddy/msp/MspCodec.java.

import { fromJson, toJson, MspProtocolError } from './signal.mjs';

/** 4-byte big-endian length + UTF-8 JSON, exactly like msp-ts / msp-py. */
export function encodeFrame(signal) {
  const body = Buffer.from(JSON.stringify(toJson(signal)), 'utf8');
  const frame = Buffer.allocUnsafe(4 + body.length);
  frame.writeUInt32BE(body.length, 0);
  body.copy(frame, 4);
  return frame;
}

export class FrameDecoder {
  constructor(maxFrameBytes) {
    this.maxFrameBytes = maxFrameBytes;
    this.buffer = Buffer.alloc(0);
  }

  /** Feed bytes; returns complete signals. Throws on a broken frame (close the connection). */
  push(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const signals = [];
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32BE(0);
      if (length > this.maxFrameBytes) {
        throw new MspProtocolError(`MSP frame length out of bounds: ${length}`);
      }
      if (this.buffer.length < 4 + length) break;
      const body = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      let parsed;
      try {
        parsed = JSON.parse(body.toString('utf8'));
      } catch (bad) {
        throw new MspProtocolError(`unreadable MSP signal: ${bad.message}`);
      }
      signals.push(fromJson(parsed));
    }
    return signals;
  }
}
