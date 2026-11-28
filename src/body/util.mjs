// SPDX-License-Identifier: LGPL-3.0-only
// Part of Buddy (https://github.com/Buddy-MC/Buddy).

import vec3 from 'vec3';

export function normalizedName(name) {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  return trimmed.includes(':') ? trimmed.split(':').pop() : trimmed;
}

export function blockId(bot, name) {
  const id = normalizedName(name);
  const block = bot.registry.blocksByName[id];
  if (!block) throw new Error(`no such block: ${name}; try the exact id, e.g. minecraft:iron_ore`);
  return block.id;
}

export function itemType(bot, name) {
  const id = normalizedName(name);
  const item = bot.registry.itemsByName[id];
  if (!item) throw new Error(`no such item: ${name}; try the exact id, e.g. minecraft:oak_log`);
  return item;
}

export function itemInInventory(bot, name) {
  const id = normalizedName(name);
  const items = bot.inventory.items();
  const found = items.find((item) => item.name === id);
  if (found) return found;
  for (const item of bot.inventory.slots) {
    if (item && item.name === id) return item;
  }
  return null;
}

export function itemSummary(item) {
  if (!item) return null;
  return { name: item.name, count: item.count ?? 1, slot: item.slot };
}

export function findPlayer(bot, name) {
  if (typeof name !== 'string') return null;
  const wanted = name.toLowerCase();
  for (const [username, player] of Object.entries(bot.players)) {
    if (username.toLowerCase() === wanted) return player;
  }
  return null;
}

export function findEntity(bot, ref) {
  if (ref == null) return null;
  if (typeof ref === 'number' || (typeof ref === 'string' && /^\d+$/.test(ref.trim()))) {
    return bot.entities[Number(ref)] ?? null;
  }
  if (typeof ref === 'string') {
    const player = findPlayer(bot, ref);
    if (player?.entity) return player.entity;
    const wanted = ref.toLowerCase();
    let best = null;
    let bestDistance = Infinity;
    for (const entity of Object.values(bot.entities)) {
      if (entity === bot.entity) continue;
      const label = (entity.username ?? entity.name ?? '').toLowerCase();
      if (label !== wanted) continue;
      const distance = entity.position.distanceTo(bot.entity.position);
      if (distance < bestDistance) {
        best = entity;
        bestDistance = distance;
      }
    }
    return best;
  }
  if (typeof ref === 'object') {
    if (ref.id != null && bot.entities[ref.id]) return bot.entities[ref.id];
    if (typeof ref.username === 'string') return findEntity(bot, ref.username);
    if (typeof ref.name === 'string') return findEntity(bot, ref.name);
  }
  return null;
}

export function resolveEntity(bot, ref) {
  const entity = findEntity(bot, ref);
  if (!entity) throw new Error(`no such entity nearby: ${describe(ref)}`);
  return entity;
}

export function resolvePos(bot, where) {
  if (where == null) throw new Error('missing place');
  if (typeof where === 'string') {
    const entity = findEntity(bot, where);
    if (entity) return entity.position.clone();
    const player = findPlayer(bot, where);
    if (player?.entity) return player.entity.position.clone();
    const block = nearestBlock(bot, where);
    if (block) return block.position.clone();
    throw new Error(`no entity, player or block named ${where} nearby`);
  }
  if (typeof where !== 'object' || Array.isArray(where)) {
    throw new Error(`not a place: ${describe(where)}`);
  }
  if (where.pos != null) return resolvePos(bot, where.pos);
  if (where.nearest != null) return resolvePos(bot, where.nearest);
  if (where.id != null && bot.entities[where.id]) return bot.entities[where.id].position.clone();
  if (Number.isFinite(where.x) && Number.isFinite(where.z)) {
    const y = Number.isFinite(where.y) ? where.y : bot.entity.position.y;
    return vec3(where.x, y, where.z);
  }
  if (typeof where.name === 'string') {
    const entity = findEntity(bot, where.name);
    if (entity) return entity.position.clone();
    const block = nearestBlock(bot, where.name);
    if (block) return block.position.clone();
    throw new Error(`no entity or block named ${where.name} nearby`);
  }
  throw new Error(`not a place: ${describe(where)}`);
}

export function resolveBlock(bot, where, maxDistance = 64) {
  if (where == null) throw new Error('missing block');
  if (typeof where === 'string') {
    const block = bot.findBlock({ matching: blockId(bot, where), maxDistance });
    if (!block) throw new Error(`no ${where} within ${maxDistance} blocks`);
    return block;
  }
  if (typeof where === 'object' && !Array.isArray(where)) {
    if (where.pos != null) {
      const pos = resolvePos(bot, where.pos);
      const block = bot.blockAt(pos);
      if (!block) throw new Error(`no loaded block at ${formatPos(pos)}`);
      return block;
    }
    if (Number.isFinite(where.x) && Number.isFinite(where.z)) {
      const pos = resolvePos(bot, where);
      const block = bot.blockAt(pos);
      if (!block) throw new Error(`no loaded block at ${formatPos(pos)}`);
      return block;
    }
    if (typeof where.name === 'string') {
      const block = bot.findBlock({ matching: blockId(bot, where.name), maxDistance });
      if (!block) throw new Error(`no ${where.name} within ${maxDistance} blocks`);
      return block;
    }
  }
  throw new Error(`not a block: ${describe(where)}`);
}

export function nearestBlock(bot, name) {
  return bot.findBlock({ matching: blockId(bot, name), maxDistance: 64 });
}

export function blockPositions(bot, names, radius, count) {
  const ids = names.map((name) => blockId(bot, name));
  const found = bot.findBlocks({ matching: ids, maxDistance: radius, count });
  return found
    .filter((pos) => {
      const block = bot.blockAt(pos);
      return block && names.some((name) => block.name === normalizedName(name));
    })
    .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
}

export function vecOf(position) {
  if (!position) return null;
  return {
    x: round(position.x),
    y: round(position.y),
    z: round(position.z),
  };
}

export function formatPos(position) {
  const v = vecOf(position);
  return v ? `(${v.x}, ${v.y}, ${v.z})` : '(unknown)';
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

export function normalizeDegrees(degrees) {
  let value = degrees % 360;
  if (value > 180) value -= 360;
  if (value < -180) value += 360;
  return Math.round(value * 10) / 10;
}

export function distanceTo(bot, position) {
  return round(bot.entity.position.distanceTo(position));
}

export function isPlainTable(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

export function abortError() {
  const bad = new Error('interrupted');
  bad.name = 'AbortError';
  bad.kind = 'INTERRUPTED';
  return bad;
}

export function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError();
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(abortError());
    };
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function abortable(signal, promise, timeoutMs = 0, onTimeout = null) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => finish(reject, abortError());
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          onTimeout?.();
        } catch {
          // best effort
        }
        finish(reject, new Error(`timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      timer.unref?.();
    }
    promise.then(
      (value) => finish(resolve, value),
      (bad) => finish(reject, bad),
    );
  });
}

export function clampInt(value, fallback, lo, hi) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, Math.floor(n)));
}

export function clampNumber(value, fallback, lo, hi) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

export function describe(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function entityLabel(entity) {
  if (!entity) return '';
  return entity.username ?? entity.name ?? entity.displayName?.toString?.() ?? String(entity.id);
}

export function playerAt(bot, name) {
  const player = findPlayer(bot, name);
  return player?.entity ?? null;
}

export function allEntities(bot) {
  return Object.values(bot.entities).filter((entity) => entity && entity !== bot.entity);
}

export const OPTION_KEYS = new Set([
  'count', 'max', 'radius', 'at', 'timeout', 'seconds', 'distance', 'force', 'maxDistance',
]);

/** Split trailing options table off a variadic Lua call. */
export function splitOptions(args) {
  const copy = [...args];
  let opts = {};
  if (copy.length > 0) {
    const last = copy[copy.length - 1];
    if (isPlainTable(last)) {
      const keys = Object.keys(last);
      const looksLikeOptions = keys.length > 0 && keys.every((key) => OPTION_KEYS.has(key));
      if (looksLikeOptions) opts = copy.pop();
    }
  }
  return { targets: copy, opts };
}
