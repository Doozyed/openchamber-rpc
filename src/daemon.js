#!/usr/bin/env node
// openchamber-rpc daemon: watches the shared OpenCode database and keeps the
// Discord Rich Presence card in sync with whichever client (OpenChamber or
// OpenCode) is busy. Started detached by the CLI; `node src/daemon.js` runs it
// in the foreground.
import fs from 'node:fs';
import path from 'node:path';
import { Client } from './discord-ipc.js';
import { loadConfig, configPath, rpcHome } from './config.js';
import { buildActivity, sanitizeActivity, statusOf, throttleDecision, reconnectPlan, activityErrorKind } from './presence.js';
import { currentSession, dbPath } from './opencode.js';

const home = rpcHome();
const pidFile = path.join(home, 'daemon.pid');
const logFile = path.join(home, 'daemon.log');
const stateFile = path.join(home, 'state.json');
const stopFile = path.join(home, 'stop');

fs.mkdirSync(home, { recursive: true });

function readPid() {
  try { return Number(fs.readFileSync(pidFile, 'utf8').trim()) || null; } catch { return null; }
}
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.join(' ')}`;
  try { fs.appendFileSync(logFile, line + '\n'); } catch { /* logging must never kill the daemon */ }
}

// One daemon per profile: bail out if the pid in the pid file is still alive.
const existing = readPid();
if (existing && existing !== process.pid && alive(existing)) process.exit(0);
try {
  const st = fs.statSync(logFile);
  if (st.size > 512 * 1024) fs.writeFileSync(logFile, '');
} catch { /* no log yet */ }
fs.writeFileSync(pidFile, String(process.pid));

let cfg = loadConfig().config;
let cfgMtime = fileMtime(configPath());

function fileMtime(p) {
  try { return fs.statSync(p).mtimeMs; } catch { return 0; }
}

let lastGood = null; // last successfully read session state, kept across a transient DB error
let client = null;
let connected = false;
let connecting = false;
let nextConnectAt = 0;
let reconnectDelay = 0;
let warnedNoClient = false;
let lastSentHash = null;
let lastSentAt = 0;
let recentSends = [];
let cleared = true;
let lastSnapshotJson = '';
let stopping = false;
let timer = null;

log(`daemon start pid=${process.pid} node=${process.version} db=${dbPath()}`);

function reloadConfigIfChanged() {
  const m = fileMtime(configPath());
  if (m === cfgMtime) return;
  cfgMtime = m;
  const res = loadConfig();
  if (res.error) { log('config.json invalid, keeping previous config:', res.error); return; }
  const prevId = cfg.clientId;
  cfg = res.config;
  if (client && prevId !== cfg.clientId) {
    try { client.destroy(); } catch { /* already gone */ }
    client = null; connected = false; nextConnectAt = 0; lastSentHash = null; cleared = true;
  }
  if (String(cfg.clientId || '').trim() !== String(prevId || '').trim()) warnedNoClient = false;
  log('config reloaded');
}

function scheduleReconnect(present) {
  const plan = reconnectPlan({ delayMs: reconnectDelay, absent: !present });
  reconnectDelay = plan.nextDelayMs;
  nextConnectAt = Date.now() + plan.waitMs;
}

async function connect() {
  if (!String(cfg.clientId || '').trim()) {
    // No Discord application configured yet: stay up, just don't retry every tick.
    if (!warnedNoClient) { warnedNoClient = true; log(`no clientId configured — add your Discord application id to ${configPath()}`); }
    nextConnectAt = Date.now() + 30_000;
    return;
  }
  connecting = true;
  const c = new Client({ clientId: cfg.clientId });
  c.on('disconnected', () => {
    if (c !== client) return;
    client = null; connected = false;
    scheduleReconnect(true);
    log('discord disconnected');
  });
  try {
    await c.login();
    if (stopping) { c.destroy(); return; }
    client = c; connected = true; reconnectDelay = 0; nextConnectAt = 0;
    cleared = true; lastSentHash = null; // a fresh connection holds no activity
    log(`connected to Discord as ${c.user?.username || '?'}`);
  } catch (e) {
    try { c.destroy(); } catch { /* already gone */ }
    scheduleReconnect(e.code !== 'ECONNREFUSED');
    log(`discord not reachable (${e.code || e.message}); retrying in ${Math.ceil((nextConnectAt - Date.now()) / 1000)}s`);
  } finally {
    connecting = false;
  }
}

function discover(now) {
  const staleMs = Math.max(1, Number(cfg.staleMin) || 10) * 60_000;
  try {
    const res = currentSession({ staleMin: cfg.staleMin, now });
    lastGood = res && res.state ? res.state : null;
    return lastGood;
  } catch (e) {
    log('session read failed:', e.message);
    if (lastGood && now - (lastGood.lastEventAt || 0) <= staleMs) return lastGood;
    lastGood = null;
    return null;
  }
}

// One SET_ACTIVITY write, paced so Discord never sees a burst.
async function push(activity, now) {
  if (!(client && connected)) return;
  const gapMs = Number(cfg.minWriteGapMs) || 4000;
  const windowMs = Number(cfg.writeWindowMs) || 20000;
  const maxPer = Number(cfg.maxWritesPerWindow) || 4;
  const pace = (hash) => throttleDecision({
    hash, lastSentHash, lastSentAt, now, gapMs, recentSends, windowMs, maxPerWindow: maxPer,
    keepaliveMs: Math.max(0, Number(cfg.keepaliveSec) || 0) * 1000,
  });

  if (!activity) {
    if (cleared) return;
    if (pace('clear').action !== 'send') return;
    try {
      await client.user.clearActivity();
      cleared = true; lastSentAt = now; recentSends.push(now); lastSentHash = null;
      log('presence cleared');
    } catch (e) {
      log('clearActivity failed:', e.code || e.message);
    }
    return;
  }

  const hash = JSON.stringify(activity);
  if (pace(hash).action !== 'send') return;
  try {
    await client.user.setActivity(activity);
    lastSentHash = hash; lastSentAt = now; recentSends.push(now); cleared = false;
    log(`presence: ${activity.name} | ${activity.details || ''} | ${activity.state || ''}`);
  } catch (e) {
    lastSentAt = now; recentSends.push(now);
    log('setActivity failed:', activityErrorKind(e), e.message);
    if (e && (e.code === 'ENOTCONN' || e.code === 'ECONNRESET' || e.code === 'ETIMEDOUT')) {
      try { client?.destroy(); } catch { /* already gone */ }
      client = null; connected = false;
      scheduleReconnect(true);
      return;
    }
    // Discord refused the card itself: try a text-only card so the profile isn't blank.
    if (typeof e.code === 'number' && (activity.largeImageKey || activity.buttons)) {
      const bare = sanitizeActivity({ name: activity.name, details: activity.details, state: activity.state, startTimestamp: activity.startTimestamp });
      try {
        await client.user.setActivity(bare);
        lastSentHash = hash; cleared = false;
        log('presence: text-only fallback accepted');
      } catch (e2) {
        lastSentHash = hash;
        log('setActivity fallback failed:', activityErrorKind(e2), e2.message);
      }
    } else {
      lastSentHash = hash; // don't hammer the same rejected card every poll
    }
  }
}

function writeSnapshot(state, activity, now) {
  const snap = {
    pid: process.pid,
    updatedAt: now,
    connected: !!(client && connected),
    discordUser: (client && client.user && client.user.username) || null,
    status: state ? statusOf(state) : null,
    activity: activity || null,
    session: state ? {
      client: state.client,
      id: state.sessionId,
      title: state.title,
      project: state.project,
      directory: state.directory,
      model: state.model,
      variant: state.variant,
      agent: state.agent,
      active: state.active,
      kind: state.kind,
      tool: state.active && state.tool ? state.tool.label : null,
      tokens: state.tokens,
      startedAt: state.sessionStartedAt,
    } : null,
  };
  const json = JSON.stringify(snap);
  if (json === lastSnapshotJson) return;
  lastSnapshotJson = json;
  try { fs.writeFileSync(stateFile, json); } catch (e) { log('state write failed:', e.message); }
}

async function tick() {
  if (stopping) return;
  const now = Date.now();
  try {
    if (fs.existsSync(stopFile)) { await shutdown('stop requested'); return; }
    reloadConfigIfChanged();
    if (!client && !connecting && now >= nextConnectAt) await connect();
    const state = discover(now);
    const raw = state ? buildActivity(state, cfg, now) : null;
    const activity = raw ? sanitizeActivity(raw) : null;
    await push(activity, now);
    writeSnapshot(state, activity, now);
  } catch (e) {
    log('tick error:', (e && e.stack) || e);
  } finally {
    if (!stopping) {
      const poll = Math.max(500, Number(cfg.pollMs) || 2000);
      timer = setTimeout(tick, poll);
    }
  }
}

async function shutdown(reason) {
  if (stopping) return;
  stopping = true;
  if (timer) clearTimeout(timer);
  log('stopping:', reason);
  try {
    if (client && connected) { await client.user.clearActivity(); log('presence cleared'); }
  } catch { /* best effort */ }
  try { client?.destroy(); } catch { /* already gone */ }
  try { if (readPid() === process.pid) fs.unlinkSync(pidFile); } catch { /* already gone */ }
  try { if (fs.existsSync(stopFile)) fs.unlinkSync(stopFile); } catch { /* already gone */ }
  process.exit(0);
}

process.on('SIGINT', () => { shutdown('SIGINT'); });
process.on('SIGTERM', () => { shutdown('SIGTERM'); });
process.on('uncaughtException', (e) => { log('uncaught:', (e && e.stack) || e); shutdown('uncaughtException'); });
process.on('unhandledRejection', (e) => { log('unhandled rejection:', (e && e.stack) || e); });
process.on('exit', () => { try { if (readPid() === process.pid) fs.unlinkSync(pidFile); } catch { /* already gone */ } });

tick();
