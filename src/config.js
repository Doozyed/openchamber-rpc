// Defaults and config file handling. Config lives in ~/.openchamber-rpc/config.json
// (override the folder with OPENCHAMBER_RPC_HOME). Everything is optional: missing
// keys fall back to DEFAULT_CONFIG.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// The icon art lives in the project repo; swap these for your own URLs
// (or Discord application asset keys) if you host your own copy.
export const ICONS_BASE = 'https://raw.githubusercontent.com/Doozyed/openchamber-rpc/main/assets';

// clientId is the Application ID of the Discord application openchamber-rpc
// uses for the local RPC handshake. Default is the OpenChamber app published
// with this project, so the voice-chat badge is the OpenChamber cube out of
// the box; Discord prints the activity `name` (see appName) after "Playing".
// Point it at your own app with `openchamber-rpc client <id>` (e.g. one made
// with assets/opencode-app-icon.png for the OpenCode badge).
export const DEFAULT_CONFIG = {
  clientId: '1587975464658673707',
  // 'auto' = the detected client name (OpenChamber or OpenCode); any other string is used as-is.
  appName: 'auto',
  // Hide project/session names on the card.
  private: false,
  showElapsed: true,
  pollMs: 2000,
  // Clear the card once no session has written anything for this many minutes.
  staleMin: 10,
  // Discord drops the whole presence if SET_ACTIVITY is pushed past ~5 writes
  // per 20s. Leave these alone unless you know why you are changing them.
  minWriteGapMs: 4000,
  maxWritesPerWindow: 4,
  writeWindowMs: 20000,
  // Re-send an unchanged card after this many seconds of write silence; 0 = off.
  keepaliveSec: 60,
  // Idle cards cycle through the info frames at this interval.
  rotationMs: 12000,
  // Up to 2 link buttons shown on the card: [{ label, url }].
  buttons: [],
  // Card images per client: keys openchamber and opencode, each { idle, thinking, working }.
  images: {
    openchamber: {
      idle: `${ICONS_BASE}/openchamber-idle.png`,
      thinking: `${ICONS_BASE}/openchamber-thinking.gif`,
      working: `${ICONS_BASE}/openchamber-working.gif`,
    },
    opencode: {
      idle: `${ICONS_BASE}/opencode-idle.png`,
      thinking: `${ICONS_BASE}/opencode-thinking.gif`,
      working: `${ICONS_BASE}/opencode-working.gif`,
    },
  },
};

export function rpcHome(env = process.env) {
  return env.OPENCHAMBER_RPC_HOME || path.join(os.homedir(), '.openchamber-rpc');
}
export function configPath(env = process.env) {
  return path.join(rpcHome(env), 'config.json');
}

export function mergeConfig(user = {}) {
  const u = user && typeof user === 'object' && !Array.isArray(user) ? user : {};
  const ui = u.images && typeof u.images === 'object' && !Array.isArray(u.images) ? u.images : {};
  const brand = (name) => ({ ...DEFAULT_CONFIG.images[name], ...(ui[name] && typeof ui[name] === 'object' ? ui[name] : {}) });
  const merged = {
    ...DEFAULT_CONFIG,
    ...u,
    images: { openchamber: brand('openchamber'), opencode: brand('opencode') },
    buttons: Array.isArray(u.buttons) ? u.buttons : DEFAULT_CONFIG.buttons,
  };
  // An empty clientId in an old config file means "unset": fall back to the bundled app.
  if (typeof merged.clientId !== 'string' || !merged.clientId.trim()) merged.clientId = DEFAULT_CONFIG.clientId;
  return merged;
}

// → { config, error, exists }. A broken config file falls back to defaults and
// reports the parse error rather than taking the daemon down.
export function loadConfig(env = process.env) {
  const p = configPath(env);
  let raw;
  try {
    raw = fs.readFileSync(p, 'utf8');
  } catch (e) {
    return { config: mergeConfig({}), error: e.code === 'ENOENT' ? null : e.message, exists: e.code !== 'ENOENT' };
  }
  try {
    return { config: mergeConfig(JSON.parse(raw)), error: null, exists: true };
  } catch (e) {
    return { config: mergeConfig({}), error: e.message, exists: true };
  }
}

export function ensureConfigFile(env = process.env) {
  const p = configPath(env);
  if (fs.existsSync(p)) return { path: p, created: false };
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n');
  return { path: p, created: true };
}

// Shallow-merge `patch` into the user's file (keeps any keys we don't know about).
export function updateConfig(patch, env = process.env) {
  const p = configPath(env);
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { /* missing or broken: start clean */ }
  const next = { ...raw, ...patch };
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(next, null, 2) + '\n');
  return next;
}
