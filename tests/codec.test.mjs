import test from 'node:test';
import assert from 'node:assert/strict';
import { FrameDecoder, encodeFrame } from '../src/msp/codec.mjs';
import { T, fromJson, makeSignal, toJson, withPayload, withReqid, withTarget } from '../src/msp/signal.mjs';

test('codec: the envelope always has the eight fields', () => {
  const signal = withPayload(
    withReqid(withTarget(makeSignal(T.TOOL_CALL, 'brain'), 'buddy-mf'), 'r-1'),
    { tool: 'lua', args: { code: 'return 1' } },
  );
  const json = toJson(signal);
  assert.deepEqual(Object.keys(json), [
    'type', 'source', 'pattern', 'target', 'path', 'reqid', 'payload', 'timestamp',
  ]);
  assert.equal(json.type, 'tool_call');
  assert.equal(json.target, 'buddy-mf');
  assert.equal(json.reqid, 'r-1');
  assert.equal(json.payload.tool, 'lua');
});

test('codec: 4-byte big-endian frames survive arbitrary chunking', () => {
  const signal = withPayload(makeSignal(T.SIGNAL, 'buddy-mf'), { hello: 'world' });
  const frame = encodeFrame(signal);
  assert.equal(frame.readUInt32BE(0), frame.length - 4);

  const decoder = new FrameDecoder(1024);
  assert.deepEqual(decoder.push(frame.subarray(0, 3)), []);
  assert.deepEqual(decoder.push(frame.subarray(3, 10)), []);
  const signals = decoder.push(frame.subarray(10));
  assert.equal(signals.length, 1);
  assert.equal(signals[0].payload.hello, 'world');
});

test('codec: unknown top-level keys become extras', () => {
  const raw = {
    type: 'signal',
    source: 'brain',
    path: 'buddy.event',
    payload: { text: 'hi' },
    timestamp: 123.5,
    request_id_hint: 'extra',
  };
  const signal = fromJson(raw);
  assert.equal(signal.extras.request_id_hint, 'extra');
  assert.equal(toJson(signal).request_id_hint, 'extra');
});

test('codec: a broken frame length closes the connection', () => {
  const decoder = new FrameDecoder(1024);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(4096, 0);
  assert.throws(() => decoder.push(header), /out of bounds/);
});

test('codec: a signal needs type and source', () => {
  assert.throws(() => fromJson({ type: 'signal' }), /needs string 'type' and 'source'/);
});
