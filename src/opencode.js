// Reads what OpenChamber and OpenCode are doing, straight from the OpenCode
// server database (~/.local/share/opencode/opencode.db, node:sqlite read-only).
//
// OpenChamber and OpenCode share that database. Every session row says which
// client it came from: OpenChamber tags its sessions with an `openchamber` key
// in metadata (and keeps ad-hoc chats under openchamber/chats), plain OpenCode
// sessions carry neither.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { projectOf } from './presence.js';

const DEFAULT_STALE_MIN = 10;

// --- where the database lives ------------------------------------------------

export function dataDir(env = process.env) {
  if (env.OPENCODE_DATA_DIR) return env.OPENCODE_DATA_DIR;
  return path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opencode');
}

export function dbPath(env = process.env) {
  if (env.OPENCODE_DB) return env.OPENCODE_DB;
  const candidates = [path.join(dataDir(env), 'opencode.db')];
  if (process.platform === 'win32' && env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, 'opencode', 'opencode.db'));
  if (process.platform === 'darwin') candidates.push(path.join(os.homedir(), 'Library', 'Application Support', 'opencode', 'opencode.db'));
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

// --- reading a session row ----------------------------------------------------

function parseJson(text) {
  if (text && typeof text === 'object') return text;
  try { return JSON.parse(text); } catch { return null; }
}

const num = (v) => (v == null || !Number.isFinite(Number(v)) ? 0 : Number(v));

// OpenChamber sessions carry an `openchamber` key in metadata or live under
// .../openchamber/chats/...; everything else in the shared database is OpenCode.
export function detectClient(row) {
  const meta = parseJson(row && row.metadata);
  if (meta && typeof meta === 'object' && !Array.isArray(meta) && Object.prototype.hasOwnProperty.call(meta, 'openchamber')) {
    return 'OpenChamber';
  }
  const dir = String((row && row.directory) || '').replace(/\\/g, '/').toLowerCase();
  if (dir.includes('/openchamber/chats/')) return 'OpenChamber';
  return 'OpenCode';
}

// Same rule as the OpenCode session projector: a session is busy while its last
// execution started after the last one finished. time_suspended/doorbell are
// queue bookkeeping, not activity.
export function isBusy(row) {
  if (!row || row.time_busy == null) return false;
  const idle = row.time_idle == null ? -1 : num(row.time_idle);
  return num(row.time_busy) > idle;
}

// model is stored as JSON ({"id","providerID","variant"}); tolerate plain strings too.
export function parseModel(row) {
  const m = parseJson(row && row.model);
  if (m && typeof m === 'object') {
    return { id: m.id ? String(m.id) : null, variant: m.variant ? String(m.variant) : null };
  }
  const plain = String((row && row.model) || '').trim();
  return plain ? { id: plain, variant: null } : { id: null, variant: null };
}

// Ad-hoc OpenChamber chats live in .../openchamber/chats/<date>/session-<uuid>;
// the session title is a much better card name than that folder.
export function projectName(row, client) {
  const dir = String((row && row.directory) || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (/\/openchamber\/chats\/[^/]+\/session-[^/]+$/i.test(dir)) {
    const title = String((row && row.title) || '').trim();
    return title || client || 'OpenChamber';
  }
  return projectOf(dir) || client || 'OpenCode';
}

// --- tool → short human label ---------------------------------------------------

// First word that actually names a program: skips PowerShell-style variable
// assignments and the `&` call operator, unquotes paths, drops a script suffix.
function commandToken(line) {
  let s = String(line || '').trim();
  for (let i = 0; i < 4; i++) {
    const next = s.replace(/^\$[\w:]+\s*=\s*/, '').replace(/^&\s+/, '').trim();
    if (next === s) break;
    s = next;
  }
  if (!s) return null;
  const quoted = s.match(/^["']([^"']+)["']\s*(.*)$/);
  if (quoted) return quoted[2].trim() ? { raw: quoted[1], rest: quoted[2].trim() } : null; // bare quoted value = assignment
  const tok = s.split(/\s+/)[0];
  return { raw: tok.replace(/^["']|["']$/g, ''), rest: s.slice(tok.length).trim() };
}

export function commandLabel(command) {
  const list = Array.isArray(command) ? command : (typeof command === 'string' ? [command] : []);
  const raw = list.map(String).join('\n');
  if (!raw.trim()) return 'running a command';
  const lines = raw.split(/\r?\n/).flatMap((l) => l.split(';')).map((l) => l.trim()).filter(Boolean);
  let picked = null;
  for (const line of lines.slice(0, 12)) {
    picked = commandToken(line);
    if (picked) break;
  }
  if (!picked) return 'running a command';
  let base = picked.raw.split(/[\\/]/).filter(Boolean).pop() || '';
  base = base.replace(/\.(exe|cmd|bat|ps1|sh)$/i, '');
  if (!base) return 'running a command';
  const sub = base === 'git' ? picked.rest.split(/\s+/)[0] : null;
  const head = sub && sub && !sub.startsWith('-') ? `git ${sub}` : base;
  return `running ${head.length > 30 ? head.slice(0, 29) + '…' : head}`;
}

function fileLabel(input) {
  const p = input.path || input.filePath || input.file_path || input.file;
  if (!p) return null;
  const base = String(p).replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || '';
  return base.length > 30 ? base.slice(0, 29) + '…' : base || null;
}

function urlHost(value) {
  const first = Array.isArray(value) ? value[0] : value;
  if (!first) return null;
  try { return new URL(String(first)).host; } catch { return null; }
}

// name + input of the running tool → the words shown after the model name.
export function toolLabel(name, input) {
  const n = String(name || '').toLowerCase();
  const inp = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  switch (n) {
    case 'shell': case 'bash': case 'terminal': case 'execute_command':
      return commandLabel(inp.command ?? inp.commands ?? inp.cmd);
    case 'write': case 'edit': case 'apply_patch': case 'multiedit': {
      const f = fileLabel(inp);
      return f ? `editing ${f}` : 'editing files';
    }
    case 'read': {
      const f = fileLabel(inp);
      return f ? `reading ${f}` : 'reading files';
    }
    case 'glob': case 'grep': case 'search': case 'find':
      return 'searching the code';
    case 'webfetch': case 'fetch': case 'web_fetch': {
      const host = urlHost(inp.url ?? inp.urls);
      return host ? `fetching ${host}` : 'fetching web content';
    }
    case 'websearch': case 'web_search':
      return 'searching the web';
    case 'execute': case 'code':
      return 'running code';
    case 'subagent': case 'task': case 'agent':
      return inp.description ? `subagent: ${String(inp.description)}` : 'running a subagent';
    case 'todowrite': case 'todo': case 'todoread':
      return 'planning';
    case 'compress':
      return 'compacting context';
    case 'question': case 'ask':
      return 'asking a question';
    case 'skill':
      return 'consulting a skill';
    case 'search_context':
      return 'searching its memory';
    case 'openchamber_memory':
      return 'saving a memory';
    case 'openchamber_render': case 'render':
      return 'rendering a card';
    default:
      return n ? String(name).replace(/_/g, ' ') : null;
  }
}

// --- live turn details ------------------------------------------------------------

// For a busy session: is it thinking, running a tool, or writing the reply?
// The last message tells us: an assistant message with a running tool part =
// working; its trailing reasoning part = thinking; trailing text part =
// responding; a compaction message = compacting. Returns null when nothing
// conclusive is there yet (the caller still knows the session is busy).
export function readLive(db, sessionId) {
  const msg = db.prepare('SELECT id, type, data FROM session_message WHERE session_id = ? ORDER BY seq DESC LIMIT 1').get(sessionId);
  if (!msg) return null;
  if (msg.type === 'compaction') {
    const d = parseJson(msg.data) || {};
    return d.status === 'completed' || d.status === 'error' ? null : { kind: 'compacting', tool: null };
  }
  if (msg.type === 'user') return { kind: 'thinking', tool: null };
  if (msg.type !== 'assistant') return null;

  const parts = db.prepare('SELECT type, data FROM session_part WHERE message_id = ? ORDER BY ordinal DESC LIMIT 4').all(msg.id);
  for (const p of parts) {
    if (p.type !== 'tool') continue;
    const d = parseJson(p.data) || {};
    const st = d.state && d.state.status ? d.state.status : d.status;
    if (st === 'running') {
      const label = toolLabel(d.name, (d.state && d.state.input) || d.input);
      return { kind: 'tool', tool: label ? { label } : null };
    }
  }
  const last = parts[0];
  if (!last) return { kind: 'thinking', tool: null };
  if (last.type === 'reasoning') return { kind: 'thinking', tool: null };
  if (last.type === 'text') return { kind: 'writing', tool: null };
  // newest part is a finished tool: the model is digesting its output
  return { kind: 'thinking', tool: null };
}

// --- sessions -----------------------------------------------------------------------

const SESSION_COLUMNS = 'id, parent_id, title, directory, agent, model, metadata, time_created, time_updated, time_idle, time_busy, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, cost, version';

export function openDb(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { db.exec('PRAGMA busy_timeout = 1000'); } catch { /* older sqlite */ }
  return db;
}

// Rows touched within the window, newest first. Busy rows are pulled in even
// when their touch time looks old, so a long silent turn is never missed.
export function listSessions(db, { maxAgeMs = 15 * 60_000, now = Date.now(), limit = 60 } = {}) {
  return db.prepare(`
    SELECT ${SESSION_COLUMNS} FROM session_v2
    WHERE time_updated >= ? OR (time_busy IS NOT NULL AND time_busy > COALESCE(time_idle, -1))
    ORDER BY time_updated DESC LIMIT ?`).all(now - maxAgeMs, limit);
}

// Busy wins, top-level sessions beat subagent children, newest touch breaks ties.
// A busy turn stays eligible however long it runs silently: OpenCode clears
// time_busy via time_idle when the turn ends, aborts or errors.
export function pickSession(rows, { now = Date.now(), staleMs = DEFAULT_STALE_MIN * 60_000 } = {}) {
  const fresh = (rows || []).filter((r) => r && (now - num(r.time_updated) <= staleMs || isBusy(r)));
  if (!fresh.length) return null;
  const busy = fresh.filter(isBusy).sort((a, b) => ((a.parent_id ? 1 : 0) - (b.parent_id ? 1 : 0)) || (num(b.time_updated) - num(a.time_updated)));
  if (busy.length) return busy[0];
  return [...fresh].sort((a, b) => num(b.time_updated) - num(a.time_updated))[0];
}

// DB row → plain state object consumed by presence.js.
export function readState(db, row, now = Date.now()) {
  const client = detectClient(row);
  const { id: model, variant } = parseModel(row);
  const active = isBusy(row);
  const live = active ? readLive(db, row.id) : null;
  const input = num(row.tokens_input), output = num(row.tokens_output), reasoning = num(row.tokens_reasoning);
  return {
    client,
    sessionId: row.id,
    title: row.title || null,
    project: projectName(row, client),
    directory: row.directory || null,
    model,
    variant,
    agent: row.agent || null,
    parentId: row.parent_id || null,
    active,
    kind: live ? live.kind : null,
    tool: live ? live.tool : null,
    tokens: {
      input, output, reasoning,
      cacheRead: num(row.tokens_cache_read),
      cacheWrite: num(row.tokens_cache_write),
      total: input + output + reasoning,
    },
    cost: num(row.cost),
    turnStartedAt: num(row.time_busy) || null,
    turnCompletedAt: num(row.time_idle) || null,
    sessionStartedAt: num(row.time_created) || null,
    lastEventAt: num(row.time_updated) || now,
    opencodeVersion: row.version || null,
  };
}

// The session the card should show right now, or null when nothing is recent.
// → { path, state, sessions } (sessions = rows looked at, for --json/debug).
export function currentSession({ staleMin = DEFAULT_STALE_MIN, now = Date.now(), env = process.env, file } = {}) {
  const source = file || dbPath(env);
  if (!fs.existsSync(source)) return null;
  let db = null;
  try {
    db = openDb(source);
    const staleMs = Math.max(1, Number(staleMin) || DEFAULT_STALE_MIN) * 60_000;
    const rows = listSessions(db, { maxAgeMs: staleMs + 60_000, now });
    const row = pickSession(rows, { now, staleMs });
    if (!row) return { path: source, state: null, sessions: rows };
    return { path: source, state: readState(db, row, now), sessions: rows };
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}
