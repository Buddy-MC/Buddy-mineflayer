import test from 'node:test';
import assert from 'node:assert/strict';
import { runLua, formatReceipt } from '../src/lua/runner.mjs';

const LIMITS = {
  max_calls: 20,
  wall_ms: 10000,
  max_print_chars: 5000,
  max_response_bytes: 1024 * 1024,
};

function ctx(signal = new AbortController().signal) {
  return { signal };
}

test('Lua: synchronous calls, ipairs and pairs on real tables', async () => {
  const catalog = new Map([
    ['buddy.status.self', {
      handler: async () => ({
        name: 'Steve',
        hp: 20,
        pos: { x: 1, y: 2, z: 3 },
        list: [10, 20, 30],
      }),
    }],
  ]);
  const outcome = await runLua({
    code: `
      local s = buddy.status.self()
      local total = 0
      for i, v in ipairs(s.list) do total = total + v end
      local keys = {}
      for k in pairs(s) do keys[#keys + 1] = k end
      table.sort(keys)
      print(s.name, total, table.concat(keys, ","))
      return s.pos.z
    `,
    ctx: ctx(),
    limits: LIMITS,
    catalog,
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.calls, 1);
  assert.equal(outcome.returnedText, '3');
  assert.match(outcome.printed, /Steve\t60\t/);
  assert.match(outcome.printed, /list/);
  assert.match(formatReceipt(outcome), /^ok · 1 calls/);
});

test('Lua: arguments keep their tables and options', async () => {
  const seen = [];
  const catalog = new Map([
    ['buddy.work.dig', {
      handler: async (callCtx, args) => {
        seen.push(args);
        callCtx.onProgress?.('dug one');
        return { dug: 1, block: args[0] };
      },
    }],
  ]);
  const outcome = await runLua({
    code: `local r = buddy.work.dig({x = 4, y = 5, z = 6}, {count = 2}); return r.block.x`,
    ctx: ctx(),
    limits: LIMITS,
    catalog,
  });
  assert.equal(outcome.ok, true);
  assert.deepEqual(seen[0][0], { x: 4, y: 5, z: 6 });
  assert.deepEqual(seen[0][1], { count: 2 });
  assert.equal(outcome.returnedText, '4');
  assert.equal(outcome.stderr[0].message, 'dug one');
  assert.equal(outcome.stderr[0].path, 'buddy.work.dig');
});

test('Lua: a failed call raises, pcall catches, stderr records it', async () => {
  const catalog = new Map([
    ['buddy.boom', { handler: async () => { throw new Error('nope'); } }],
  ]);
  const outcome = await runLua({
    code: `
      local ok, err = pcall(function() buddy.boom() end)
      print(ok, err)
      return ok
    `,
    ctx: ctx(),
    limits: LIMITS,
    catalog,
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.returnedText, 'false');
  assert.match(outcome.printed, /false\tnope/);
  assert.equal(outcome.stderr[0].message, 'nope');
  assert.equal(outcome.stderr[0].path, 'buddy.boom');
});

test('Lua: an uncaught error fails the program', async () => {
  const catalog = new Map([['buddy.boom', { handler: async () => { throw new Error('nope'); } }]]);
  const outcome = await runLua({
    code: `buddy.boom()`,
    ctx: ctx(),
    limits: LIMITS,
    catalog,
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.error, /nope/);
  assert.match(formatReceipt(outcome), /^error ·/);
});

test('Lua: the call budget stops runaway programs', async () => {
  const catalog = new Map([['buddy.tick', { handler: async () => true }]]);
  const outcome = await runLua({
    code: `
      for i = 1, 6 do pcall(function() buddy.tick() end) end
      return 1
    `,
    ctx: ctx(),
    limits: { ...LIMITS, max_calls: 3 },
    catalog,
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.calls, 6);
  assert.ok(outcome.stderr.some((entry) => /exceeded 3 API calls/.test(entry.message)));
});

test('Lua: abort terminates a running program', async () => {
  const controller = new AbortController();
  const catalog = new Map([
    ['buddy.wait', {
      handler: async (callCtx) => new Promise((resolve, reject) => {
        const abort = () => reject(Object.assign(new Error('interrupted'), { name: 'AbortError' }));
        if (callCtx.signal.aborted) abort();
        else callCtx.signal.addEventListener('abort', abort, { once: true });
      }),
    }],
  ]);
  const running = runLua({
    code: `buddy.wait()`,
    ctx: { signal: controller.signal },
    limits: LIMITS,
    catalog,
  });
  setTimeout(() => controller.abort(), 100);
  const outcome = await running;
  assert.equal(outcome.ok, false);
  assert.equal(outcome.aborted, true);
});

test('Lua: returned values are described without exploding', async () => {
  const outcome = await runLua({
    code: `local t = {}; for i = 1, 30 do t[i] = i end; return t`,
    ctx: ctx(),
    limits: LIMITS,
    catalog: new Map(),
  });
  assert.equal(outcome.ok, true);
  assert.match(outcome.returnedText, /\.\.\. \(30 items\)/);
});
