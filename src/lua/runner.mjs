// SPDX-License-Identifier: LGPL-3.0-only
// Part of Buddy (https://github.com/Buddy-MC/Buddy).

import { Worker } from 'node:worker_threads';
import { CATALOG_BY_PATH } from '../body/actions.mjs';

const RECEIPT_LIMIT = 60000;

/**
 * Run one Lua program in a fresh worker with the body available synchronously.
 * The main thread stays in charge of mineflayer; each buddy.* call is answered
 * by the catalog handler and the worker resumes where it stopped.
 */
export async function runLua({ code, ctx, limits, catalog = CATALOG_BY_PATH }) {
  const responseBytes = Math.max(65536, Number(limits.max_response_bytes) || 8 * 1024 * 1024);
  const sab = new SharedArrayBuffer(8 + responseBytes);
  const control = new Int32Array(sab, 0, 2);
  const shared = new Uint8Array(sab, 8);
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
    workerData: {
      sab,
      code,
      paths: [...catalog.keys()],
      limits: {
        maxCalls: limits.max_calls,
        wallMillis: limits.wall_ms,
        maxPrintChars: limits.max_print_chars,
      },
    },
  });

  let settled = false;
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const finish = (value) => {
    if (settled) return;
    settled = true;
    resolveDone(value);
  };

  const write = (answer) => {
    if (settled) return;
    let bytes;
    try {
      bytes = Buffer.from(JSON.stringify(answer), 'utf8');
    } catch (bad) {
      bytes = Buffer.from(JSON.stringify({ ok: false, error: `answer not serializable: ${bad.message}` }), 'utf8');
    }
    if (bytes.length > responseBytes) {
      bytes = Buffer.from(JSON.stringify({ ok: false, error: `answer too large: ${bytes.length} bytes` }), 'utf8');
    }
    shared.set(bytes.subarray(0, responseBytes));
    Atomics.store(control, 1, Math.min(bytes.length, responseBytes));
    Atomics.store(control, 0, 1);
    Atomics.notify(control, 0, 1);
  };

  worker.on('message', async (message) => {
    if (settled) return;
    if (message.kind === 'call') {
      const entry = catalog.get(message.path);
      const notes = [];
      let answer;
      try {
        if (!entry) throw new Error(`unknown API function: ${message.path}`);
        const value = await entry.handler({
          ...ctx,
          onProgress: (text) => {
            const note = String(text);
            notes.push(note);
            ctx.onProgress?.(note);
          },
        }, Array.isArray(message.args) ? message.args : []);
        answer = { ok: true, value: sanitize(value), notes };
      } catch (bad) {
        const aborted = bad?.name === 'AbortError' || bad?.kind === 'INTERRUPTED' || ctx.signal?.aborted;
        answer = {
          ok: false,
          error: aborted ? 'interrupted' : (bad?.message ?? String(bad)),
          kind: aborted ? 'INTERRUPTED' : bad?.kind,
          hint: bad?.hint,
        };
      }
      write(answer);
      return;
    }
    if (message.kind === 'done') {
      finish({
        ok: Boolean(message.ok),
        error: message.error,
        returnedText: message.returned ?? 'nil',
        printed: message.printed ?? '',
        stderr: Array.isArray(message.stderr) ? message.stderr : [],
        calls: message.calls ?? 0,
        wallMs: message.wallMs ?? 0,
      });
    }
  });

  worker.on('error', (bad) => finish({
    ok: false,
    error: `Lua worker failed: ${bad?.message ?? String(bad)}`,
    returnedText: 'nil',
    printed: '',
    stderr: [],
    calls: 0,
    wallMs: Date.now(),
  }));

  const watchdog = setTimeout(() => {
    finish({
      ok: false,
      error: 'program exceeded its wall-clock limit',
      returnedText: 'nil',
      printed: '',
      stderr: [],
      calls: 0,
      wallMs: limits.wall_ms,
    });
    worker.terminate().catch(() => {});
  }, Math.max(1000, limits.wall_ms) + 3000);
  watchdog.unref?.();

  const onAbort = () => {
    finish({
      ok: false,
      error: 'interrupted',
      aborted: true,
      returnedText: 'nil',
      printed: '',
      stderr: [],
      calls: 0,
      wallMs: 0,
    });
    worker.terminate().catch(() => {});
  };
  ctx.signal?.addEventListener('abort', onAbort, { once: true });

  const result = await done;
  clearTimeout(watchdog);
  ctx.signal?.removeEventListener('abort', onAbort);
  worker.terminate().catch(() => {});
  return result;
}

export function formatReceipt(outcome) {
  const seconds = ((outcome.wallMs ?? 0) / 1000).toFixed(1);
  const lines = [outcome.ok
    ? `ok · ${outcome.calls ?? 0} calls · ${seconds} s`
    : `error · ${outcome.calls ?? 0} calls · ${seconds} s`];
  if (!outcome.ok) {
    lines.push('', outcome.error || 'the program failed');
  }
  if (outcome.stderr?.length > 0) {
    lines.push('', 'stderr:');
    for (const entry of outcome.stderr) {
      const where = entry.line ? `line ${entry.line} ` : '';
      lines.push(`${where}${entry.path}: ${entry.message}`);
    }
  }
  if (outcome.returnedText && outcome.returnedText !== 'nil') {
    lines.push('', 'returned:', outcome.returnedText);
  }
  if (outcome.printed) {
    lines.push('', 'stdout:', outcome.printed.replace(/\n$/, ''));
  }
  let text = lines.join('\n');
  if (text.length > RECEIPT_LIMIT) text = `${text.slice(0, RECEIPT_LIMIT)}\n… (receipt truncated)`;
  return text;
}

function sanitize(value, depth = 0) {
  if (value == null) return null;
  if (depth > 10) return null;
  const type = typeof value;
  if (type === 'number') return Number.isFinite(value) ? value : null;
  if (type === 'string' || type === 'boolean') return value;
  if (type === 'bigint') return Number(value);
  if (type === 'function') return null;
  if (Array.isArray(value)) {
    return value.map((item) => {
      const clean = sanitize(item, depth + 1);
      return clean == null ? false : clean;
    });
  }
  if (type === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (item == null || typeof item === 'function') continue;
      const clean = sanitize(item, depth + 1);
      if (clean != null) out[key] = clean;
    }
    return out;
  }
  return String(value);
}
