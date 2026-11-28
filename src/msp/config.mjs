// SPDX-License-Identifier: LGPL-3.0-only
// Ported from buddy-api/common/src/main/java/com/buddymc/buddy/msp/MspConfig.java.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIG_DIR = path.join(PROJECT_ROOT, 'config', 'buddy', 'mineflayer');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

export function defaults() {
  return {
    msp: {
      enabled: true,
      node_id: 'buddy-mf',
      host: '127.0.0.1',
      port: 8767,
      nodes_dir: '',
      allow_peers: [],
      max_frame_bytes: 16 * 1024 * 1024,
      sync_wait_ms: 4000,
      stall_after_ms: 60000,
      auto_cancel_ms: 0,
      cancel_on_release: true,
      claim_token: '',
    },
    server: {
      host: '127.0.0.1',
      port: 25565,
      version: '1.21.1',
      auth: 'offline',
      view_distance: 'normal',
    },
    owner: '',
    chat: 'mention',
    reconnect: true,
    skills_dir: '',
    data_dir: '',
    lua: {
      max_calls: 200,
      wall_ms: 300000,
      max_response_bytes: 8 * 1024 * 1024,
      max_print_chars: 20000,
    },
    buddies: [],
  };
}

function isObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function merge(base, override) {
  if (!isObject(override)) return base;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (isObject(value) && isObject(out[key])) out[key] = merge(out[key], value);
    else out[key] = value;
  }
  return out;
}

function clamp(value, lo, hi, fallback) {
  return Number.isFinite(value) ? Math.max(lo, Math.min(hi, value)) : fallback;
}

function normalize(raw) {
  const d = defaults();
  const merged = merge(d, raw);
  const msp = merged.msp;
  const server = merged.server;
  const lua = merged.lua;

  const peers = Array.isArray(msp.allow_peers)
    ? msp.allow_peers.filter((p) => typeof p === 'string')
    : [];

  return {
    ...merged,
    msp: {
      ...msp,
      enabled: msp.enabled !== false,
      node_id: typeof msp.node_id === 'string' && msp.node_id.trim() ? msp.node_id.trim() : d.msp.node_id,
      host: typeof msp.host === 'string' && msp.host.trim() ? msp.host.trim() : d.msp.host,
      port: clamp(Number(msp.port), 0, 65535, d.msp.port),
      nodes_dir: typeof msp.nodes_dir === 'string' ? msp.nodes_dir : '',
      allow_peers: peers,
      max_frame_bytes: clamp(Number(msp.max_frame_bytes), 64 * 1024, 64 * 1024 * 1024, d.msp.max_frame_bytes),
      sync_wait_ms: clamp(Number(msp.sync_wait_ms), 200, 30000, d.msp.sync_wait_ms),
      stall_after_ms: Math.max(0, Number(msp.stall_after_ms) || 0),
      auto_cancel_ms: Math.max(0, Number(msp.auto_cancel_ms) || 0),
      cancel_on_release: msp.cancel_on_release !== false,
      claim_token: typeof msp.claim_token === 'string' ? msp.claim_token : '',
    },
    server: {
      ...server,
      host: typeof server.host === 'string' && server.host.trim() ? server.host.trim() : d.server.host,
      port: clamp(Number(server.port), 1, 65535, d.server.port),
      version: typeof server.version === 'string' ? server.version : d.server.version,
      auth: server.auth === 'microsoft' ? 'microsoft' : 'offline',
      view_distance: typeof server.view_distance === 'string' ? server.view_distance : 'normal',
    },
    owner: typeof merged.owner === 'string' ? merged.owner : '',
    chat: ['all', 'mention', 'off'].includes(merged.chat) ? merged.chat : 'mention',
    reconnect: merged.reconnect !== false,
    skills_dir: typeof merged.skills_dir === 'string' ? merged.skills_dir : '',
    data_dir: typeof merged.data_dir === 'string' ? merged.data_dir : '',
    lua: {
      max_calls: clamp(Number(lua.max_calls), 1, 10000, d.lua.max_calls),
      wall_ms: clamp(Number(lua.wall_ms), 1000, 3600000, d.lua.wall_ms),
      max_response_bytes: clamp(Number(lua.max_response_bytes), 65536, 64 * 1024 * 1024, d.lua.max_response_bytes),
      max_print_chars: clamp(Number(lua.max_print_chars), 1000, 1000000, d.lua.max_print_chars),
    },
    buddies: Array.isArray(merged.buddies)
      ? merged.buddies.filter(isObject).map((b) => ({
        name: typeof b.name === 'string' && b.name.trim() ? b.name.trim() : '',
        username: typeof b.username === 'string' && b.username.trim() ? b.username.trim() : '',
        auth: b.auth === 'microsoft' ? 'microsoft' : undefined,
        owner: typeof b.owner === 'string' ? b.owner : undefined,
      }))
      : [],
  };
}

export function configPath() {
  return process.env.BUDDY_MF_CONFIG ? path.resolve(process.env.BUDDY_MF_CONFIG) : CONFIG_FILE;
}

export function loadConfig(explicitPath = configPath()) {
  const file = path.resolve(explicitPath);
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (missing) {
    if (missing.code !== 'ENOENT') {
      console.warn(`[config] could not read ${file}: ${missing.message}; using defaults`);
    } else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(defaults(), null, 2)}\n`, 'utf8');
      console.log(`[config] wrote default config to ${file}`);
    }
  }
  const config = normalize(raw ?? {});
  config.path = file;
  config.project_root = PROJECT_ROOT;
  config.msp.nodes_path = nodesPath(config.msp.nodes_dir);
  config.skills_path = skillsPath(config.skills_dir);
  config.data_path = dataPath(config.data_dir);
  return config;
}

function dataPath(dataDir) {
  if (typeof dataDir === 'string' && dataDir.trim()) return path.resolve(dataDir);
  return path.join(PROJECT_ROOT, 'data');
}

function nodesPath(nodesDir) {
  if (typeof nodesDir === 'string' && nodesDir.trim()) return path.resolve(nodesDir);
  return path.join(os.homedir(), '.msp', 'nodes');
}

function skillsPath(skillsDir) {
  if (typeof skillsDir === 'string' && skillsDir.trim()) return path.resolve(skillsDir);
  const inRepo = path.resolve(PROJECT_ROOT, '..', 'Buddy-Mod', 'buddy', 'common', 'src', 'main', 'resources', 'buddy', 'skills');
  if (fs.existsSync(inRepo)) return inRepo;
  return path.join(PROJECT_ROOT, 'skills');
}

export function validNodeId(id) {
  return typeof id === 'string' && /^[a-z0-9_-]+$/.test(id);
}

export function loopsBack(host) {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}
