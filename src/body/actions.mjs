// SPDX-License-Identifier: LGPL-3.0-only
// Part of Buddy (https://github.com/Buddy-MC/Buddy).
// The subset of Numen's `buddy.*` body API that maps cleanly onto mineflayer.

import pathfinderModule from 'mineflayer-pathfinder';
import vec3 from 'vec3';
import {
  abortable,
  allEntities,
  blockId,
  blockPositions,
  clampInt,
  clampNumber,
  describe,
  distanceTo,
  entityLabel,
  findEntity,
  findPlayer,
  formatPos,
  isPlainTable,
  itemInInventory,
  itemSummary,
  itemType,
  normalizedName,
  normalizeDegrees,
  resolveBlock,
  resolveEntity,
  resolvePos,
  sleep,
  splitOptions,
  throwIfAborted,
  vecOf,
} from './util.mjs';

const { goals } = pathfinderModule;

function entry(path, signature, summary, handler, params = []) {
  return { path, signature, summary, params, handler };
}

function requireBody(ctx) {
  if (!ctx?.bot?.entity) throw new Error('the body is not spawned');
  return ctx.bot;
}

async function walkNear(bot, position, range, signal) {
  const distance = bot.entity.position.distanceTo(position);
  if (distance <= Math.max(range + 0.5, 2.5)) return;
  if (!bot.pathfinder) throw new Error('pathfinder is not available');
  await abortable(
    signal,
    bot.pathfinder.goto(new goals.GoalNear(position.x, position.y, position.z, range)),
    20000,
    () => bot.pathfinder.setGoal(null),
  );
}

function biomeName(bot) {
  try {
    const block = bot.blockAt(bot.entity.position);
    const biome = block?.biome;
    if (biome == null) return null;
    return typeof biome === 'string' ? biome : (biome.name ?? null);
  } catch {
    return null;
  }
}

function heldSummary(bot) {
  const main = itemSummary(bot.heldItem);
  const off = itemSummary(bot.inventory?.slots?.[45]);
  return { mainhand: main, offhand: off };
}

function entitySummary(bot, entity) {
  const out = {
    id: entity.id,
    name: entity.name,
    type: entity.type,
    kind: entity.kind,
    pos: vecOf(entity.position),
    distance: distanceTo(bot, entity.position),
  };
  if (typeof entity.username === 'string') out.username = entity.username;
  if (typeof entity.health === 'number') out.health = entity.health;
  return out;
}

function matchesEntityName(entity, wanted) {
  if (!wanted || wanted === '*' || wanted === 'any') return true;
  const key = wanted.toLowerCase();
  const username = typeof entity.username === 'string' ? entity.username.toLowerCase() : '';
  const name = typeof entity.name === 'string' ? normalizedName(entity.name)?.toLowerCase() : '';
  const kind = typeof entity.kind === 'string' ? entity.kind.toLowerCase() : '';
  const type = typeof entity.type === 'string' ? entity.type.toLowerCase() : '';
  if (key === 'player' || key === 'players') return type === 'player' || username !== '';
  if (key === 'hostile' || key === 'monster' || key === 'enemy') return kind.includes('hostile');
  if (key === 'passive' || key === 'animal') return kind.includes('passive') || kind.includes('neutral');
  if (key === 'mob' || key === 'mobs') return type === 'mob' || kind.includes('mob');
  return username === key || name === key;
}

function parseNames(value) {
  if (Array.isArray(value)) return value.map((v) => String(v));
  if (typeof value === 'string') return [value];
  return null;
}

function bestHarvestTool(bot, block) {
  try {
    return bot.pathfinder?.bestHarvestTool?.(block) ?? null;
  } catch {
    return null;
  }
}

async function equipHarvestTool(bot, block) {
  const tool = bestHarvestTool(bot, block);
  if (!tool) return;
  if (bot.heldItem?.name === tool.name) return;
  await bot.equip(tool, 'hand').catch(() => {});
}

export const CATALOG = [
  entry(
    'buddy.status.self',
    'buddy.status.self()',
    'Your body right now: name, gamemode, health, hunger, position, facing, dimension, held items.',
    async (ctx) => {
      const bot = requireBody(ctx);
      return {
        id: ctx.body.id,
        name: bot.username,
        gameMode: bot.game?.gameMode ?? null,
        hp: bot.health,
        maxHp: 20,
        food: bot.food,
        saturation: bot.foodSaturation,
        pos: vecOf(bot.entity.position),
        facing: {
          yaw: normalizeDegrees(bot.entity.yaw * 180 / Math.PI),
          pitch: normalizeDegrees(bot.entity.pitch * 180 / Math.PI),
        },
        dimension: bot.game?.dimension ?? null,
        biome: biomeName(bot),
        hands: heldSummary(bot),
      };
    },
  ),
  entry(
    'buddy.status.owner',
    'buddy.status.owner()',
    'The player configured as your owner: online or not, position and distance. nil when no owner is configured.',
    async (ctx) => {
      const bot = requireBody(ctx);
      const name = ctx.body.owner || ctx.config.owner;
      if (!name) return null;
      const player = findPlayer(bot, name);
      if (!player?.entity) return { name, online: false };
      return {
        name,
        online: true,
        pos: vecOf(player.entity.position),
        distance: distanceTo(bot, player.entity.position),
      };
    },
  ),
  entry(
    'buddy.status.world',
    'buddy.status.world()',
    'The world: dimension, game time, day, weather, biome.',
    async (ctx) => {
      const bot = requireBody(ctx);
      return {
        dimension: bot.game?.dimension ?? null,
        time: bot.time?.timeOfDay ?? null,
        day: bot.time?.day ?? null,
        isDay: bot.time?.isDay ?? null,
        raining: bot.isRaining ?? null,
        thundering: (bot.thunderState ?? 0) > 0,
        biome: biomeName(bot),
      };
    },
  ),
  entry(
    'buddy.scan.blocks',
    'buddy.scan.blocks(name|{names...}, {radius?, count?}) -> list',
    'Blocks of the given type(s) near you, nearest first. Each entry is {name, pos, distance}.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const { targets, opts } = splitOptions(args);
      const names = parseNames(targets[0]);
      if (!names || names.length === 0) throw new Error('scan.blocks needs a block name');
      const radius = clampInt(opts.radius, 32, 1, 128);
      const count = clampInt(opts.count, 10, 1, 64);
      return blockPositions(bot, names, radius, count).map((pos) => ({
        name: bot.blockAt(pos)?.name ?? names[0],
        pos: vecOf(pos),
        distance: distanceTo(bot, pos),
      }));
    },
  ),
  entry(
    'buddy.scan.entities',
    'buddy.scan.entities(name?, {radius?, count?}) -> list',
    'Entities near you, nearest first. name may be an id, a player name, hostile/passive/mob/player. Entries are {id, name, type, kind, pos, distance}.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const { targets, opts } = splitOptions(args);
      const wanted = typeof targets[0] === 'string' ? targets[0] : null;
      const radius = clampInt(opts.radius, 32, 1, 128);
      const count = clampInt(opts.count, 10, 1, 64);
      return allEntities(bot)
        .filter((entity) => entity.position.distanceTo(bot.entity.position) <= radius)
        .filter((entity) => matchesEntityName(entity, wanted))
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))
        .slice(0, count)
        .map((entity) => entitySummary(bot, entity));
    },
  ),
  entry(
    'buddy.scan.entity',
    'buddy.scan.entity(ref) -> table',
    'One entity in full: id, name, username, type, kind, position, distance, health.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const entity = resolveEntity(bot, args[0]);
      return entitySummary(bot, entity);
    },
  ),
  entry(
    'buddy.scan.block',
    'buddy.scan.block(where) -> table',
    'One block: name, position, hardness, whether you can dig it now, and the best tool you carry.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const block = resolveBlock(bot, args[0]);
      const tool = bestHarvestTool(bot, block);
      return {
        name: block.name,
        pos: vecOf(block.position),
        hardness: block.hardness,
        inReach: bot.entity.position.distanceTo(block.position) <= 4.5,
        diggable: bot.canDigBlock(block),
        tool: tool?.name ?? null,
      };
    },
  ),
  entry(
    'buddy.move.walk',
    'buddy.move.walk(where, distance?)',
    'Go to a place on foot: a position, a block, a player/entity name, or a scan entry. distance is how close counts as there (1-64).',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const pos = resolvePos(bot, args[0]);
      const range = clampInt(args[1], 1, 1, 64);
      ctx.onProgress?.(`walking to ${formatPos(pos)}`);
      await abortable(
        ctx.signal,
        bot.pathfinder.goto(new goals.GoalNear(pos.x, pos.y, pos.z, range)),
        45000,
        () => bot.pathfinder.setGoal(null),
      );
      return {
        pos: vecOf(bot.entity.position),
        distance: distanceTo(bot, pos),
        arrived: bot.entity.position.distanceTo(pos) <= range + 0.75,
      };
    },
  ),
  entry(
    'buddy.move.follow',
    'buddy.move.follow(who, seconds?, distance?)',
    'Follow an entity or player on foot for a while (default 60 s, at most 1200 s).',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const entity = resolveEntity(bot, args[0]);
      const seconds = clampInt(args[1], 60, 1, 1200);
      const range = clampInt(args[2], 3, 2, 16);
      bot.pathfinder.setGoal(new goals.GoalFollow(entity, range), true);
      const until = Date.now() + seconds * 1000;
      try {
        while (Date.now() < until) {
          throwIfAborted(ctx.signal);
          if (!bot.entities[entity.id]) break;
          await sleep(500, ctx.signal);
        }
      } finally {
        bot.pathfinder.setGoal(null);
      }
      return { followed: entityLabel(entity), seconds, distance: distanceTo(bot, entity.position) };
    },
  ),
  entry(
    'buddy.move.away',
    'buddy.move.away(from, distance?)',
    'Get at least distance (default 8) blocks away from a place or entity, on foot.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const from = resolvePos(bot, args[0]);
      const distance = clampNumber(args[1], 8, 2, 128);
      const self = bot.entity.position;
      let dx = self.x - from.x;
      let dz = self.z - from.z;
      let length = Math.hypot(dx, dz);
      if (length < 0.001) {
        dx = 1;
        dz = 0;
        length = 1;
      }
      const target = { x: self.x + (dx / length) * distance, y: self.y, z: self.z + (dz / length) * distance };
      await abortable(
        ctx.signal,
        bot.pathfinder.goto(new goals.GoalNear(target.x, target.y, target.z, 1)),
        45000,
        () => bot.pathfinder.setGoal(null),
      );
      return { pos: vecOf(bot.entity.position), distance: distanceTo(bot, from) };
    },
  ),
  entry(
    'buddy.move.look',
    'buddy.move.look(where)',
    'Look at a place, block or entity.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const pos = resolvePos(bot, args[0]);
      await abortable(ctx.signal, bot.lookAt(vec3(pos.x, pos.y + 0.5, pos.z), true));
      return {
        yaw: normalizeDegrees(bot.entity.yaw * 180 / Math.PI),
        pitch: normalizeDegrees(bot.entity.pitch * 180 / Math.PI),
      };
    },
  ),
  entry(
    'buddy.move.stop',
    'buddy.move.stop()',
    'Stop walking, digging and the current pathfinder goal.',
    async (ctx) => {
      const bot = requireBody(ctx);
      bot.pathfinder?.stop?.();
      bot.pathfinder?.setGoal?.(null);
      bot.stopDigging?.();
      bot.clearControlStates?.();
      return { ok: true };
    },
  ),
  entry(
    'buddy.work.dig',
    'buddy.work.dig(target..., {count?, radius?}) -> {dug, blocks}',
    'Dig blocks: a block name (nearest ones), a position/block/scan entry, or several. Walks up to those out of reach.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const { targets, opts } = splitOptions(args);
      if (targets.length === 0) throw new Error('dig needs at least one block or place');
      const radius = clampInt(opts.radius, 32, 1, 128);
      const looksLikeName = (t) => typeof t === 'string'
        || (isPlainTable(t) && typeof t.name === 'string' && t.pos == null && !Number.isFinite(t.x));
      const defaultCount = looksLikeName(targets[0]) ? 1 : targets.length;
      const wanted = clampInt(opts.count, defaultCount, 1, 256);
      let dug = 0;
      const blocks = [];

      const digAt = async (pos) => {
        throwIfAborted(ctx.signal);
        let block = bot.blockAt(pos);
        if (!block || block.name === 'air') return null;
        if (bot.entity.position.distanceTo(block.position) > 4.5) {
          await walkNear(bot, block.position, 1, ctx.signal);
          block = bot.blockAt(pos);
        }
        if (!block || block.name === 'air') return null;
        await equipHarvestTool(bot, block);
        if (!bot.canDigBlock(block)) throw new Error(`cannot dig ${block.name} at ${formatPos(pos)}`);
        await abortable(ctx.signal, bot.dig(block, true), 20000, () => bot.stopDigging());
        ctx.onProgress?.(`dug ${block.name} at ${formatPos(pos)}`);
        return block.name;
      };

      for (const target of targets) {
        if (dug >= wanted) break;
        if (typeof target === 'string' || (isPlainTable(target) && typeof target.name === 'string'
          && target.pos == null && !Number.isFinite(target.x))) {
          const name = typeof target === 'string' ? target : target.name;
          const positions = blockPositions(bot, [name], radius, wanted - dug);
          let lastError = null;
          for (const pos of positions) {
            if (dug >= wanted) break;
            try {
              const nameDug = await digAt(pos);
              if (nameDug) {
                dug += 1;
                blocks.push({ name: nameDug, pos: vecOf(pos) });
              }
            } catch (bad) {
              if (bad?.name === 'AbortError') throw bad;
              lastError = bad;
            }
          }
          if (dug === 0 && positions.length > 0 && lastError) throw lastError;
        } else {
          const pos = resolvePos(bot, target);
          const nameDug = await digAt(pos);
          if (nameDug) {
            dug += 1;
            blocks.push({ name: nameDug, pos: vecOf(pos) });
          }
        }
      }
      if (dug === 0) throw new Error('nothing was dug: no reachable target blocks');
      return { dug, blocks };
    },
  ),
  entry(
    'buddy.work.collect',
    'buddy.work.collect({name?, count?, radius?, seconds?}) -> {collected}',
    'Walk to dropped items on the ground and pick them up.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const opts = isPlainTable(args[0]) ? args[0] : {};
      const wanted = clampInt(opts.count, 64, 1, 256);
      const radius = clampInt(opts.radius, 32, 1, 128);
      const deadline = Date.now() + clampInt(opts.seconds, 60, 1, 600) * 1000;
      const itemName = typeof opts.name === 'string' ? opts.name.toLowerCase() : null;
      let collected = 0;
      while (collected < wanted && Date.now() < deadline) {
        throwIfAborted(ctx.signal);
        const candidates = allEntities(bot)
          .filter((entity) => entity.name === 'item')
          .filter((entity) => {
            if (!itemName) return true;
            const stack = entity.metadata?.item;
            const stackName = typeof stack?.name === 'string' ? stack.name.toLowerCase() : '';
            return stackName === itemName;
          })
          .filter((entity) => entity.position.distanceTo(bot.entity.position) <= radius)
          .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
        if (candidates.length === 0) break;
        const target = candidates[0];
        await walkNear(bot, target.position, 1, ctx.signal);
        const until = Date.now() + 3000;
        while (bot.entities[target.id] && Date.now() < until) {
          throwIfAborted(ctx.signal);
          await sleep(150, ctx.signal);
        }
        if (!bot.entities[target.id]) collected += 1;
        else await sleep(200, ctx.signal);
      }
      return { collected };
    },
  ),
  entry(
    'buddy.work.fish',
    'buddy.work.fish()',
    'Cast a fishing rod once from where you stand, wait for a bite and reel it in.',
    async (ctx) => {
      const bot = requireBody(ctx);
      if (bot.heldItem?.name !== 'fishing_rod') {
        const rod = itemInInventory(bot, 'fishing_rod');
        if (!rod) throw new Error('no fishing rod in your inventory');
        await bot.equip(rod, 'hand');
      }
      await abortable(ctx.signal, bot.fish(), 120000);
      return { cast: true };
    },
  ),
  entry(
    'buddy.build.block',
    'buddy.build.block(item, where)',
    'Place one block from your inventory at a place. Mineflayer extension; the upstream body places whole designs with buddy.build.place.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const item = itemInInventory(bot, args[0]);
      if (!item) throw new Error(`no ${args[0]} in your inventory`);
      const pos = resolvePos(bot, args[1]);
      const target = vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
      const existing = bot.blockAt(target);
      if (existing && existing.name !== 'air' && !isLiquid(existing)) {
        throw new Error(`there is already ${existing.name} at ${formatPos(target)}`);
      }
      await walkNear(bot, target, 2, ctx.signal);
      await bot.equip(item, 'hand');
      const faces = [
        { offset: [0, -1, 0], face: [0, 1, 0] },
        { offset: [0, 1, 0], face: [0, -1, 0] },
        { offset: [0, 0, -1], face: [0, 0, 1] },
        { offset: [0, 0, 1], face: [0, 0, -1] },
        { offset: [-1, 0, 0], face: [1, 0, 0] },
        { offset: [1, 0, 0], face: [-1, 0, 0] },
      ];
      let lastError = null;
      for (const { offset, face } of faces) {
        const reference = bot.blockAt(target.offset(offset[0], offset[1], offset[2]));
        if (!reference || reference.name === 'air' || isLiquid(reference)) continue;
        try {
          await abortable(ctx.signal, bot.placeBlock(reference, vec3(face[0], face[1], face[2])));
          const placed = bot.blockAt(target);
          if (placed && placed.name !== 'air') {
            ctx.onProgress?.(`placed ${placed.name} at ${formatPos(target)}`);
            return { placed: placed.name, pos: vecOf(target) };
          }
        } catch (bad) {
          lastError = bad;
        }
      }
      throw new Error(`could not place ${item.name} at ${formatPos(target)}${lastError ? `: ${lastError.message}` : ''}`);
    },
  ),
  entry(
    'buddy.fight.attack',
    'buddy.fight.attack(entity, {seconds?}) -> {strikes, killed}',
    'Attack one entity until it dies, disappears or the time runs out (default 30 s).',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const entity = resolveEntity(bot, args[0]);
      const opts = isPlainTable(args[1]) ? args[1] : {};
      const deadline = Date.now() + clampInt(opts.seconds, 30, 1, 300) * 1000;
      let strikes = 0;
      bot.pathfinder.setGoal(new goals.GoalFollow(entity, 2), true);
      try {
        while (Date.now() < deadline) {
          throwIfAborted(ctx.signal);
          const live = bot.entities[entity.id];
          if (!live) break;
          if (live.position.distanceTo(bot.entity.position) <= 3.6) {
            await bot.lookAt(vec3(live.position.x, live.position.y + 1.2, live.position.z), true);
            bot.attack(live);
            strikes += 1;
          }
          await sleep(600, ctx.signal);
        }
      } finally {
        bot.pathfinder.setGoal(null);
      }
      return { strikes, killed: !bot.entities[entity.id] };
    },
  ),
  entry(
    'buddy.inv.items',
    'buddy.inv.items() -> list',
    'What you carry, one entry per kind of item: {name, count, slots}.',
    async (ctx) => {
      const bot = requireBody(ctx);
      const grouped = new Map();
      for (const item of bot.inventory.items()) {
        const group = grouped.get(item.name) ?? { name: item.name, count: 0, slots: [] };
        group.count += item.count;
        group.slots.push(item.slot);
        grouped.set(item.name, group);
      }
      return [...grouped.values()].sort((a, b) => a.name.localeCompare(b.name));
    },
  ),
  entry(
    'buddy.inv.count',
    'buddy.inv.count(item) -> integer',
    'How many of one item you carry.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const name = normalizedName(args[0]);
      return bot.inventory.items().filter((item) => item.name === name).reduce((n, item) => n + item.count, 0);
    },
  ),
  entry(
    'buddy.inv.craft',
    'buddy.inv.craft(item, {count?, at?}) -> {crafted, item}',
    'Craft an item from what you carry, in your own 2x2 grid or at a crafting table named with at.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const type = itemType(bot, args[0]);
      const opts = isPlainTable(args[1]) ? args[1] : {};
      const count = clampInt(opts.count, 1, 1, 640);
      let table = null;
      if (opts.at != null) {
        table = resolveBlock(bot, opts.at, 8);
        if (!/crafting_table/.test(table.name)) throw new Error(`${table.name} is not a crafting table`);
        await walkNear(bot, table.position, 2, ctx.signal);
        table = bot.blockAt(table.position) ?? table;
      }
      let made = 0;
      while (made < count) {
        throwIfAborted(ctx.signal);
        const recipes = bot.recipesFor(type.id, null, 1, table);
        const recipe = recipes.find((r) => table != null || !r.requiresTable);
        if (!recipe) {
          throw new Error(`no recipe for ${type.name} that you can craft with what you carry`
            + `${table ? '' : ' (try {at = ...} with a crafting table)'}`
            + `${made > 0 ? `; already made ${made}` : ''}`);
        }
        await abortable(ctx.signal, bot.craft(recipe, 1, table ?? undefined), 20000);
        made += recipe.result?.count ?? 1;
        try {
          if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
        } catch {
          // window already closed
        }
        await sleep(100, ctx.signal);
      }
      return { crafted: made, item: type.name };
    },
  ),
  entry(
    'buddy.inv.drop',
    'buddy.inv.drop(item, {count?})',
    'Drop items from your inventory on the ground in front of you.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const item = itemInInventory(bot, args[0]);
      if (!item) throw new Error(`no ${args[0]} in your inventory`);
      const opts = isPlainTable(args[1]) ? args[1] : {};
      const count = clampInt(opts.count, item.count, 1, item.count);
      await abortable(ctx.signal, bot.toss(item.type, null, count));
      return { dropped: count, item: item.name };
    },
  ),
  entry(
    'buddy.inv.eat',
    'buddy.inv.eat(item?)',
    'Eat or drink something from your inventory. Without an item, the first food you carry.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      let item = null;
      if (typeof args[0] === 'string') {
        item = itemInInventory(bot, args[0]);
        if (!item) throw new Error(`no ${args[0]} in your inventory`);
      } else {
        item = bot.inventory.items().find((candidate) => bot.registry.foodsByName?.[candidate.name]) ?? null;
        if (!item) throw new Error('no food in your inventory');
      }
      await bot.equip(item, 'hand');
      await abortable(ctx.signal, bot.consume());
      return { ate: item.name };
    },
  ),
  entry(
    'buddy.inv.lookup',
    'buddy.inv.lookup(item) -> table',
    'The game\'s own facts about an item: id, display name, stack size, food points.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const type = itemType(bot, args[0]);
      const food = bot.registry.foodsByName?.[type.name];
      return {
        name: type.name,
        displayName: type.displayName,
        id: type.id,
        stackSize: type.stackSize,
        foodPoints: food?.foodPoints ?? null,
        saturation: food?.saturation ?? null,
      };
    },
  ),
  entry(
    'buddy.gear.hold',
    'buddy.gear.hold(item)',
    'Take an item from your backpack into your hand.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const item = itemInInventory(bot, args[0]);
      if (!item) throw new Error(`no ${args[0]} in your inventory`);
      await bot.equip(item, 'hand');
      return { held: item.name };
    },
  ),
  entry(
    'buddy.gear.wear',
    'buddy.gear.wear(item)',
    'Wear an item from your backpack: helmet, chestplate, leggings, boots, shield or elytra.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const item = itemInInventory(bot, args[0]);
      if (!item) throw new Error(`no ${args[0]} in your inventory`);
      const destination = destinationFor(item.name);
      if (!destination) throw new Error(`${item.name} is not something this body knows how to wear`);
      await bot.equip(item, destination);
      return { wearing: item.name, slot: destination };
    },
  ),
  entry(
    'buddy.gear.remove',
    'buddy.gear.remove(item?)',
    'Take gear off back into your backpack. Without an item, remove everything wearable.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      if (typeof args[0] === 'string') {
        const destination = destinationFor(normalizedName(args[0]));
        if (!destination) throw new Error(`${args[0]} is not a wearable slot`);
        await bot.unequip(destination);
        return { removed: args[0], slot: destination };
      }
      const slots = ['head', 'torso', 'legs', 'feet', 'off-hand'];
      const removed = [];
      for (const slot of slots) {
        try {
          await bot.unequip(slot);
          removed.push(slot);
        } catch {
          // nothing in that slot
        }
      }
      return { removed };
    },
  ),
  entry(
    'buddy.container.put',
    'buddy.container.put(where, item, count?)',
    'Open a container and put items of one kind from your inventory into it.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const block = resolveBlock(bot, args[0], 8);
      const item = itemInInventory(bot, args[1]);
      if (!item) throw new Error(`no ${args[1]} in your inventory`);
      const available = bot.inventory.items()
        .filter((i) => i.name === item.name)
        .reduce((n, i) => n + i.count, 0);
      const count = args[2] == null ? available : clampInt(args[2], available, 1, available);
      await walkNear(bot, block.position, 2, ctx.signal);
      const window = await abortable(ctx.signal, bot.openContainer(bot.blockAt(block.position) ?? block), 15000);
      try {
        await abortable(ctx.signal, window.deposit(item.type, null, count), 15000);
      } finally {
        window.close();
      }
      const after = bot.inventory.items().filter((i) => i.name === item.name).reduce((n, i) => n + i.count, 0);
      const moved = Math.max(0, available - after);
      return { moved, item: item.name, container: block.name };
    },
  ),
  entry(
    'buddy.container.take',
    'buddy.container.take(where, item, count?)',
    'Open a container and take items of one kind out into your inventory.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const block = resolveBlock(bot, args[0], 8);
      const type = itemType(bot, args[1]);
      const before = bot.inventory.items().filter((i) => i.name === type.name).reduce((n, i) => n + i.count, 0);
      await walkNear(bot, block.position, 2, ctx.signal);
      const window = await abortable(ctx.signal, bot.openContainer(bot.blockAt(block.position) ?? block), 15000);
      try {
        const available = window.containerItems()
          .filter((i) => i.name === type.name)
          .reduce((n, i) => n + i.count, 0);
        if (available <= 0) throw new Error(`no ${type.name} in that ${block.name}`);
        const count = args[2] == null ? available : clampInt(args[2], available, 1, available);
        await abortable(ctx.signal, window.withdraw(type.id, null, count), 15000);
      } finally {
        window.close();
      }
      const after = bot.inventory.items().filter((i) => i.name === type.name).reduce((n, i) => n + i.count, 0);
      return { moved: Math.max(0, after - before), item: type.name, container: block.name };
    },
  ),
  entry(
    'buddy.furnace.input',
    'buddy.furnace.input(where, item, count?)',
    'Open a furnace and put items into its input slot.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const block = resolveBlock(bot, args[0], 8);
      const type = itemType(bot, args[1]);
      const available = bot.inventory.items().filter((i) => i.name === type.name).reduce((n, i) => n + i.count, 0);
      if (available <= 0) throw new Error(`no ${type.name} in your inventory`);
      const count = args[2] == null ? Math.min(available, 64) : clampInt(args[2], available, 1, Math.min(available, 64));
      await walkNear(bot, block.position, 2, ctx.signal);
      const furnace = await abortable(ctx.signal, bot.openFurnace(bot.blockAt(block.position) ?? block), 15000);
      try {
        await abortable(ctx.signal, furnace.putInput(type.id, null, count), 15000);
      } finally {
        furnace.close();
      }
      return { item: type.name, count, container: block.name };
    },
  ),
  entry(
    'buddy.furnace.fuel',
    'buddy.furnace.fuel(where, item, count?)',
    'Open a furnace and put items into its fuel slot.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const block = resolveBlock(bot, args[0], 8);
      const type = itemType(bot, args[1]);
      const available = bot.inventory.items().filter((i) => i.name === type.name).reduce((n, i) => n + i.count, 0);
      if (available <= 0) throw new Error(`no ${type.name} in your inventory`);
      const count = args[2] == null ? Math.min(available, 64) : clampInt(args[2], available, 1, Math.min(available, 64));
      await walkNear(bot, block.position, 2, ctx.signal);
      const furnace = await abortable(ctx.signal, bot.openFurnace(bot.blockAt(block.position) ?? block), 15000);
      try {
        await abortable(ctx.signal, furnace.putFuel(type.id, null, count), 15000);
      } finally {
        furnace.close();
      }
      return { item: type.name, count, container: block.name };
    },
  ),
  entry(
    'buddy.furnace.take',
    'buddy.furnace.take(where)',
    'Open a furnace and take everything that is cooked out of its output slot.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const block = resolveBlock(bot, args[0], 8);
      await walkNear(bot, block.position, 2, ctx.signal);
      const furnace = await abortable(ctx.signal, bot.openFurnace(bot.blockAt(block.position) ?? block), 15000);
      let output = null;
      try {
        output = await abortable(ctx.signal, furnace.takeOutput(), 15000);
      } finally {
        furnace.close();
      }
      return { took: itemSummary(output) };
    },
  ),
  entry(
    'buddy.time.wait',
    'buddy.time.wait(seconds)',
    'Stand where you are for a number of seconds, then go on.',
    async (ctx, args) => {
      requireBody(ctx);
      const seconds = clampNumber(args[0], 1, 0, 3600);
      await sleep(seconds * 1000, ctx.signal);
      return { waited: seconds };
    },
  ),
  entry(
    'buddy.use.sleep',
    'buddy.use.sleep()',
    'Get into a bed you are standing next to, and say whether you are actually asleep.',
    async (ctx) => {
      const bot = requireBody(ctx);
      const bed = bot.findBlock({
        matching: (block) => block != null && typeof block.name === 'string' && block.name.endsWith('_bed'),
        maxDistance: 8,
      });
      if (!bed) throw new Error('no bed within 8 blocks');
      await walkNear(bot, bed.position, 2, ctx.signal);
      await abortable(ctx.signal, bot.sleep(bed), 20000);
      return { sleeping: Boolean(bot.isSleeping) };
    },
  ),
  entry(
    'buddy.use.wake',
    'buddy.use.wake()',
    'Get out of the bed you sleep in.',
    async (ctx) => {
      const bot = requireBody(ctx);
      if (!bot.isSleeping) return { sleeping: false };
      await bot.wake();
      return { sleeping: Boolean(bot.isSleeping) };
    },
  ),
  entry(
    'buddy.use.item',
    'buddy.use.item()',
    'Use the item in your hand (right-click at nothing in particular).',
    async (ctx) => {
      const bot = requireBody(ctx);
      bot.activateItem();
      await sleep(250, ctx.signal);
      bot.deactivateItem();
      return { used: bot.heldItem?.name ?? null };
    },
  ),
  entry(
    'buddy.use.block',
    'buddy.use.block(where)',
    'Right-click a block within reach.',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const block = resolveBlock(bot, args[0], 6);
      await walkNear(bot, block.position, 2, ctx.signal);
      await abortable(ctx.signal, bot.activateBlock(block), 10000);
      return { used: block.name, pos: vecOf(block.position) };
    },
  ),
  entry(
    'buddy.use.entity',
    'buddy.use.entity(ref)',
    'Right-click an entity within reach (a villager, a boat, a tamed wolf).',
    async (ctx, args) => {
      const bot = requireBody(ctx);
      const entity = resolveEntity(bot, args[0]);
      await walkNear(bot, entity.position, 2, ctx.signal);
      await abortable(ctx.signal, bot.activateEntity(entity), 10000);
      return { used: entityLabel(entity) };
    },
  ),
];

function isLiquid(block) {
  return typeof block?.name === 'string' && /water|lava/.test(block.name);
}

function destinationFor(name) {
  if (typeof name !== 'string') return null;
  if (/helmet|_head$|carved_pumpkin|skull/.test(name)) return 'head';
  if (/chestplate|elytra|_chest$/.test(name)) return 'torso';
  if (/leggings/.test(name)) return 'legs';
  if (/boots/.test(name)) return 'feet';
  if (name === 'shield' || name === 'totem_of_undying') return 'off-hand';
  return null;
}

export const CATALOG_BY_PATH = new Map(CATALOG.map((item) => [item.path, item]));

export function apiGuideLines() {
  return CATALOG.map((item) => `${item.signature} — ${item.summary}`);
}
