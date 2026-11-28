// SPDX-License-Identifier: LGPL-3.0-only
// Part of Buddy (https://github.com/Buddy-MC/Buddy).

import { parentPort, workerData } from 'node:worker_threads';
import { LuaFactory } from 'wasmoon';
import { PRELUDE, buildApiSource } from './prelude.mjs';

const { sab, code, paths, limits } = workerData;
const control = new Int32Array(sab, 0, 2);
const shared = new Uint8Array(sab, 8);
const decoder = new TextDecoder();

let sequence = 0;
let calls = 0;
const started = Date.now();
const stderr = [];
let printed = '';
let printedCut = 0;

/**
 * One synchronous body call. Lua runs on this worker thread; the event loop of
 * the main thread owns mineflayer. We post the request, then block on the shared
 * control word until the main thread has written the answer. This is what lets
 * plain `buddy.move.walk(...)` behave synchronously, like the mod's Lua API.
 */
function bridge(path, args) {
  const id = ++sequence;
  parentPort.postMessage({ kind: 'call', id, path, args });
  const deadline = Date.now() + 10 * 60 * 1000;
  while (Atomics.load(control, 0) === 0) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error('the body did not answer the call');
    Atomics.wait(control, 0, 0, Math.min(left, 1000));
  }
  const length = Atomics.load(control, 1);
  const json = decoder.decode(shared.subarray(0, length));
  Atomics.store(control, 0, 0);
  Atomics.store(control, 1, 0);
  return JSON.parse(json);
}

function budgetedCall(path, ...args) {
  calls += 1;
  if (calls > limits.maxCalls) {
    return JSON.stringify({ ok: false, error: `program exceeded ${limits.maxCalls} API calls` });
  }
  if (Date.now() - started > limits.wallMillis) {
    return JSON.stringify({ ok: false, error: 'program exceeded its wall-clock limit' });
  }
  try {
    return JSON.stringify(bridge(path, args));
  } catch (bad) {
    return JSON.stringify({ ok: false, error: bad?.message ?? String(bad) });
  }
}

function printText(text) {
  const value = String(text);
  const room = Math.max(0, limits.maxPrintChars - printed.length);
  if (value.length <= room) {
    printed += `${value}\n`;
  } else {
    printed += value.slice(0, room);
    printedCut += value.length - room + 1;
  }
}

function noteStderr(line, path, message) {
  if (stderr.length >= 500) return;
  stderr.push({ line: Number(line) || 0, path: String(path), message: String(message) });
}

function formatValue(value, depth = 1, seen = new WeakSet()) {
  if (value === null || value === undefined) return 'nil';
  const type = typeof value;
  if (type === 'string') return JSON.stringify(value);
  if (type === 'number' || type === 'boolean') return String(value);
  if (type === 'bigint') return String(value);
  if (type === 'function') return 'function';
  if (depth > 4) return '{...}';
  if (type === 'object') {
    if (seen.has(value)) return '<cycle>';
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        const shown = value.slice(0, 20).map((item) => formatValue(item, depth + 1, seen));
        if (value.length > 20) shown.push(`... (${value.length} items)`);
        return `{${shown.join(', ')}}`;
      }
      const keys = Object.keys(value);
      const shown = keys.slice(0, 20).map((key) => `${key} = ${formatValue(value[key], depth + 1, seen)}`);
      if (keys.length > 20) shown.push(`... (${keys.length} keys)`);
      return `{${shown.join(', ')}}`;
    } finally {
      seen.delete(value);
    }
  }
  return String(value);
}

function cleanError(bad) {
  let text = String(bad?.message ?? bad);
  text = text.replace(/^Lua Error\([^)]*\):\s*/, '');
  const lines = text.split('\n');
  return lines.slice(0, 6).join('\n');
}

async function main() {
  const factory = new LuaFactory();
  const lua = await factory.createEngine();
  try {
    lua.global.set('__buddy_call', budgetedCall);
    lua.global.set('__print_text', printText);
    lua.global.set('__stderr', noteStderr);
    await lua.doString(PRELUDE);
    await lua.doString(buildApiSource(paths));

    let ok = true;
    let error = null;
    let returned = 'nil';
    try {
      const value = await lua.doString(code);
      returned = formatValue(value);
    } catch (bad) {
      ok = false;
      error = cleanError(bad);
    }
    parentPort.postMessage({
      kind: 'done',
      ok,
      error,
      returned,
      printed,
      printedCut,
      stderr,
      calls,
      wallMs: Date.now() - started,
    });
  } finally {
    try {
      lua.global.close();
    } catch {
      // already gone
    }
  }
}

main().catch((bad) => {
  parentPort.postMessage({
    kind: 'done',
    ok: false,
    error: `Lua worker failed: ${bad?.message ?? String(bad)}`,
    returned: 'nil',
    printed,
    stderr,
    calls,
    wallMs: Date.now() - started,
  });
});
