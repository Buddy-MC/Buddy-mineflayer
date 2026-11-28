// SPDX-License-Identifier: LGPL-3.0-only
// Part of Buddy (https://github.com/Buddy-MC/Buddy).

import { EventEmitter } from 'node:events';
import path from 'node:path';
import mineflayer from 'mineflayer';
import pathfinderModule from 'mineflayer-pathfinder';
import { BODY_TOOL_SPECS } from '../body/toolspecs.mjs';
import { runLua, formatReceipt } from '../lua/runner.mjs';
import { readSkill } from '../skill/skills.mjs';
import { TodoBook } from '../skill/todo.mjs';
import { NoteBook } from '../skill/memory.mjs';

const { pathfinder, Movements } = pathfinderModule;

/** One mineflayer connection plus the body tools and the Lua engine it owns. */
export class BuddyBody extends EventEmitter {
  constructor({ spec, config, log }) {
    super();
    this.spec = spec;
    this.config = config;
    this.log = log;
    this.bot = null;
    this.companionId = null;
    this.online = false;
    this.deleted = false;
    this.startSettled = false;
    this.spawnTimer = null;
    this.kickReason = null;
    this.todos = new TodoBook();
    this.notes = null;
    this.username = spec.username || spec.name;
    this.displayName = spec.name || this.username;
  }

  get id() {
    return this.companionId;
  }

  get name() {
    return this.bot?.username || this.displayName;
  }

  get owner() {
    return this.spec.owner || this.config.owner || '';
  }

  get dataDir() {
    const safe = String(this.username).toLowerCase().replace(/[^a-z0-9_.-]+/g, '_');
    return path.join(this.config.data_path, safe);
  }

  async start() {
    if (this.bot) return this.startPromise;
    this.startSettled = false;
    this.startPromise = new Promise((resolve, reject) => {
      this.resolveStart = resolve;
      this.rejectStart = reject;
    });

    const options = {
      host: this.config.server.host,
      port: this.config.server.port,
      username: this.username,
      auth: this.spec.auth || this.config.server.auth,
      version: this.config.server.version,
      viewDistance: this.config.server.view_distance,
      checkTimeoutInterval: 60000,
      hideErrors: false,
    };
    this.log?.info(`connecting ${this.username} to ${options.host}:${options.port} (${options.version}, ${options.auth})`);
    this.bot = mineflayer.createBot(options);
    this.bot.loadPlugin(pathfinder);

    this.spawnTimer = setTimeout(() => {
      this.failStart(new Error(`timed out waiting for ${this.username} to spawn`));
      this.stop();
    }, 60000);
    this.spawnTimer.unref?.();

    this.bot.once('spawn', () => this.onSpawn());
    this.bot.on('end', (reason) => this.onEnd(reason));
    this.bot.on('kicked', (reason) => {
      this.kickReason = String(reason?.toString?.() ?? reason);
      this.log?.warn(`${this.username} was kicked: ${this.kickReason}`);
    });
    this.bot.on('error', (bad) => {
      this.log?.warn(`${this.username} connection error: ${bad.message}`);
      this.emit('failure', bad);
      if (!this.online) this.failStart(bad);
    });
    this.bot.on('chat', (username, message) => {
      if (username === this.bot.username) return;
      this.emit('chat', { body: this, username, message });
    });
    this.bot.on('death', () => {
      this.emit('event', { body: this, type: 'death', text: 'the body died', urgent: false });
    });
    return this.startPromise;
  }

  onSpawn() {
    clearTimeout(this.spawnTimer);
    this.spawnTimer = null;
    this.online = true;
    this.companionId = this.bot.player?.uuid
      || this.bot.entity?.uuid
      || `name:${String(this.username).toLowerCase()}`;
    this.configureMovements();
    this.notes = new NoteBook(path.join(this.dataDir, 'notes.json'));
    this.log?.info(`${this.name} spawned as ${this.companionId}`);
    if (!this.startSettled) {
      this.startSettled = true;
      this.resolveStart?.(this);
    }
    this.emit('up', this);
  }

  configureMovements() {
    try {
      const moves = new Movements(this.bot);
      moves.canDig = true;
      moves.allow1by1towers = true;
      moves.allowParkour = true;
      moves.allowSprinting = true;
      this.bot.pathfinder.setMovements(moves);
      this.bot.pathfinder.thinkTimeout = 10000;
    } catch (bad) {
      this.log?.warn(`could not configure pathfinder for ${this.name}: ${bad.message}`);
    }
  }

  onEnd(reason) {
    clearTimeout(this.spawnTimer);
    this.spawnTimer = null;
    const wasOnline = this.online;
    this.online = false;
    if (!this.startSettled) {
      this.startSettled = true;
      this.rejectStart?.(new Error(`disconnected before spawn${this.kickReason ? `: ${this.kickReason}` : `: ${reason}`}`));
    }
    if (wasOnline) {
      this.log?.info(`${this.name} went offline${this.kickReason ? ` (${this.kickReason})` : ''}`);
      this.emit('down', { body: this, reason: this.kickReason || reason });
    }
  }

  failStart(bad) {
    if (this.startSettled) return;
    this.startSettled = true;
    this.rejectStart?.(bad);
  }

  stop() {
    this.deleted = true;
    try {
      this.bot?.quit('bye');
    } catch {
      // socket already gone
    }
  }

  cancel() {
    try {
      this.bot?.pathfinder?.stop?.();
      this.bot?.pathfinder?.setGoal?.(null);
      this.bot?.stopDigging?.();
      this.bot?.clearControlStates?.();
    } catch (bad) {
      this.log?.warn(`could not stop ${this.name}: ${bad.message}`);
    }
  }

  async invoke(tool, args, ctx) {
    if (!this.online || !this.bot?.entity) throw new Error('buddy is not online');
    switch (tool) {
      case 'lua': {
        const code = typeof args.code === 'string' ? args.code : null;
        if (!code || !code.trim()) throw new Error("argument 'code' is missing: the Lua program");
        const outcome = await runLua({
          code,
          ctx: {
            body: this,
            bot: this.bot,
            config: this.config,
            signal: ctx.signal,
            onProgress: ctx.onProgress,
          },
          limits: this.config.lua,
        });
        return { success: Boolean(outcome.ok), message: formatReceipt(outcome) };
      }
      case 'skill':
        return readSkill(this.config.skills_path, args ?? {});
      case 'todo':
        return this.todos.write(args ?? {});
      case 'memory':
        if (!this.notes) this.notes = new NoteBook(path.join(this.dataDir, 'notes.json'));
        return this.notes.run(args ?? {});
      default:
        throw new Error(`unknown body tool: ${tool}`);
    }
  }

  runtimeState() {
    if (!this.online || !this.bot?.entity) return `${this.name}: offline`;
    const pos = this.bot.entity.position;
    const plan = this.todos.items.length > 0
      ? this.todos.items.map((item) => `${markOf(item.status)} ${item.content}`).join('; ')
      : '';
    const parts = [
      `name=${this.name}`,
      `pos=(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}, ${pos.z.toFixed(1)})`,
      `hp=${this.bot.health}`,
      `food=${this.bot.food}`,
      `dimension=${this.bot.game?.dimension ?? '?'}`,
      `online=true`,
    ];
    if (plan) parts.push(`plan=${plan}`);
    return parts.join(' ');
  }

  say(text) {
    if (!this.online || !this.bot) throw new Error('buddy is not online');
    const message = String(text ?? '').trim();
    if (!message) throw new Error('text is missing');
    this.bot.chat(message);
    return true;
  }

  static get tools() {
    return BODY_TOOL_SPECS;
  }
}

function markOf(status) {
  switch (status) {
    case 'doing': return '[>]';
    case 'done': return '[x]';
    case 'dropped': return '[-]';
    default: return '[ ]';
  }
}
