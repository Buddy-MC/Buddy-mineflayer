import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/msp/config.mjs';
import { MspMode } from '../src/msp/mode.mjs';
import { createLog } from '../src/log.mjs';
import { T, makeSignal, withTarget } from '../src/msp/signal.mjs';
import { FakeBody, FakeRoster, RawPeer, call, handshake } from './helpers.mjs';

test('MSP node: handshake, claim, task, cancel, signals', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-mf-'));
  const config = loadConfig(path.join(dir, 'config.json'));
  Object.assign(config.msp, {
    enabled: true,
    node_id: 'buddy-test',
    host: '127.0.0.1',
    port: 0,
    nodes_path: path.join(dir, 'nodes'),
    allow_peers: ['brain'],
    sync_wait_ms: 2000,
    stall_after_ms: 0,
    auto_cancel_ms: 0,
    cancel_on_release: true,
    claim_token: '',
  });
  config.chat = 'all';

  const roster = new FakeRoster();
  const body = new FakeBody({ id: '00000000-0000-0000-0000-000000000001', name: 'Tester' });
  roster.add(body);

  const mode = new MspMode({ config, roster, log: createLog('test') });
  await mode.start();
  t.after(() => {
    mode.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const peer = await RawPeer.connect(mode.server.endpoint.port);
  t.after(() => peer.close());

  const ack = await handshake(peer, 'brain');
  assert.equal(ack.source, 'buddy-test');
  assert.equal(ack.target, 'brain');

  const listed = await call(peer, 'buddy_list');
  assert.equal(listed.structuredContent.buddies.length, 1);
  assert.equal(listed.structuredContent.buddies[0].name, 'Tester');

  const refused = await call(peer, 'buddy_call', {
    companion: 'Tester',
    tool: 'lua',
    args: { code: 'return 1' },
  });
  assert.match(refused.error, /not claimed/);

  const claimed = await call(peer, 'buddy_claim', { companion: 'Tester' });
  assert.equal(claimed.structuredContent.ok, true);
  assert.equal(claimed.structuredContent.companion, body.id);

  const tools = await call(peer, 'buddy_tools');
  assert.deepEqual(tools.structuredContent.tools.map((tool) => tool.name), ['lua', 'skill', 'todo', 'memory']);

  const guide = await call(peer, 'buddy_guide');
  assert.match(guide.structuredContent.text, /buddy\.move\.walk/);

  const state = await call(peer, 'buddy_state', { companion: 'Tester' });
  assert.match(state.structuredContent.text, /pos=/);

  const called = await call(peer, 'buddy_call', {
    companion: 'Tester',
    tool: 'lua',
    args: { code: 'return 1' },
  });
  assert.equal(called.structuredContent.state, 'done');
  assert.equal(called.structuredContent.result.success, true);

  const said = await call(peer, 'buddy_say', { companion: 'Tester', text: 'hello there' });
  assert.equal(said.structuredContent.ok, true);
  assert.equal(body.spoken, 'hello there');

  const started = await call(peer, 'buddy_do', {
    companion: 'Tester',
    tool: 'lua',
    args: { code: 'slow' },
  });
  const taskId = started.structuredContent.task_id;
  assert.match(taskId, /^t-\d+$/);
  await peer.next((signal) => signal.path === 'buddy.task'
    && signal.payload.task_id === taskId
    && signal.payload.state === 'started');

  const cancelled = await call(peer, 'buddy_cancel', { task_id: taskId });
  assert.equal(cancelled.structuredContent.state, 'cancelled');
  const terminal = await peer.next((signal) => signal.path === 'buddy.task.result'
    && signal.payload.task_id === taskId
    && signal.payload.state === 'cancelled');
  assert.equal(terminal.payload.companion, body.id);

  const waited = await call(peer, 'buddy_wait', { task_id: taskId, timeout_ms: 500 });
  assert.equal(waited.structuredContent.state, 'cancelled');

  peer.send(withTarget(makeSignal(T.PING, 'brain'), 'buddy-test'));
  const pong = await peer.next((signal) => signal.type === T.PONG);
  assert.equal(pong.source, 'buddy-test');

  mode.snapshot = new Map();
  mode.tick();
  const seat = await peer.next((signal) => signal.path === 'buddy.seat'
    && signal.payload.companion === body.id
    && signal.payload.state === 'online');
  assert.equal(seat.payload.name, 'Tester');

  const bubble = await call(peer, 'buddy_bubble', { companion: 'Tester', text: 'hi' });
  assert.equal(bubble.structuredContent.ok, false);
});

test('MSP node: claim token is enforced', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-mf-token-'));
  const config = loadConfig(path.join(dir, 'config.json'));
  Object.assign(config.msp, {
    enabled: true,
    node_id: 'buddy-token',
    host: '127.0.0.1',
    port: 0,
    nodes_path: path.join(dir, 'nodes'),
    allow_peers: ['brain'],
    sync_wait_ms: 1000,
    stall_after_ms: 0,
    auto_cancel_ms: 0,
    cancel_on_release: true,
    claim_token: 'secret',
  });
  const roster = new FakeRoster();
  const body = new FakeBody({ id: '00000000-0000-0000-0000-000000000002', name: 'TokenBuddy' });
  roster.add(body);
  const mode = new MspMode({ config, roster, log: createLog('test') });
  await mode.start();
  t.after(() => {
    mode.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const peer = await RawPeer.connect(mode.server.endpoint.port);
  t.after(() => peer.close());
  await handshake(peer, 'brain');

  const bad = await call(peer, 'buddy_claim', { companion: 'TokenBuddy', token: 'wrong' });
  assert.match(bad.error, /claim token/);
  const good = await call(peer, 'buddy_claim', { companion: 'TokenBuddy', token: 'secret' });
  assert.equal(good.structuredContent.ok, true);
});
