import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  detectClient, isBusy, parseModel, projectName, commandLabel, toolLabel,
  pickSession, readState, currentSession, dbPath, dataDir,
} from '../src/opencode.js';

const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);
const OC_DIR = 'C:\\Users\\x\\.config\\openchamber\\chats\\2026-12-30\\session-aaaa';

// --- pure helpers -------------------------------------------------------------

test('detectClient: openchamber metadata or chats dir → OpenChamber, everything else → OpenCode', () => {
  assert.equal(detectClient({ metadata: '{"openchamber":{"turn":{}}}' }), 'OpenChamber');
  assert.equal(detectClient({ metadata: '{"openchamber":{}}', directory: 'C:/work/app' }), 'OpenChamber');
  assert.equal(detectClient({ metadata: '{"permissions":{"mode":"ask"}}' }), 'OpenCode');
  assert.equal(detectClient({ metadata: null, directory: 'C:/work/app' }), 'OpenCode');
  assert.equal(detectClient({ metadata: 'not json', directory: OC_DIR }), 'OpenChamber');
  assert.equal(detectClient({ metadata: '{}', directory: '/home/me/.config/openchamber/chats/2026-12-30/session-1' }), 'OpenChamber');
  assert.equal(detectClient({ metadata: '{}', directory: 'C:/work/openchamber/chats' }), 'OpenCode');
  assert.equal(detectClient({}), 'OpenCode');
});

test('isBusy follows the OpenCode projector rule', () => {
  assert.equal(isBusy({ time_busy: 200, time_idle: 100 }), true);
  assert.equal(isBusy({ time_busy: 100, time_idle: 200 }), false);
  assert.equal(isBusy({ time_busy: 100, time_idle: 100 }), false);
  assert.equal(isBusy({ time_busy: 100, time_idle: null }), true);
  assert.equal(isBusy({ time_busy: null, time_idle: 100 }), false);
  assert.equal(isBusy(null), false);
});

test('parseModel reads the JSON column and tolerates plain strings', () => {
  assert.deepEqual(parseModel({ model: '{"id":"deepseek-v4.1-flash","providerID":"opencode-go","variant":"max"}' }), { id: 'deepseek-v4.1-flash', variant: 'max' });
  assert.deepEqual(parseModel({ model: '{"id":"gpt-6.3-astra","providerID":"openai"}' }), { id: 'gpt-6.3-astra', variant: null });
  assert.deepEqual(parseModel({ model: 'claude-opus-4-5' }), { id: 'claude-opus-4-5', variant: null });
  assert.deepEqual(parseModel({ model: null }), { id: null, variant: null });
});

test('projectName: ad-hoc chats use the title, projects use the folder, else the client name', () => {
  assert.equal(projectName({ title: 'ChatGPT port with icons', directory: OC_DIR }, 'OpenChamber'), 'ChatGPT port with icons');
  assert.equal(projectName({ title: '  ', directory: OC_DIR.replace(/\\/g, '/') + '/' }, 'OpenChamber'), 'OpenChamber');
  assert.equal(projectName({ title: 'ignored', directory: 'C:\\Users\\x\\source\\repos\\Vexia Bot' }, 'OpenCode'), 'Vexia Bot');
  assert.equal(projectName({ directory: '/home/me/work/notes' }, 'OpenCode'), 'notes');
  assert.equal(projectName({ directory: null }, 'OpenCode'), 'OpenCode');
});

test('commandLabel picks the program that matters, not the shell noise', () => {
  const cases = [
    ['git status', 'running git status'],
    ['npm run build -- --watch', 'running npm'],
    ['"C:\\Program Files\\nodejs\\node.exe" script.mjs', 'running node'],
    ['$proj = "C:\\Projects\\Vexia Bot"\nGet-ChildItem $proj', 'running Get-ChildItem'],
    ['& "C:\\tools\\pwsh.exe" -NoProfile -File x.ps1', 'running pwsh'],
    ['cd /tmp && make test', 'running cd'],
    ['git -C ./repo log', 'running git'],
    ['$env:FOO = "1"; $env:BAR = "2"\nnpm test', 'running npm'],
    ['', 'running a command'],
    [null, 'running a command'],
  ];
  for (const [input, want] of cases) assert.equal(commandLabel(input), want, JSON.stringify(input));
  assert.equal(commandLabel(['bash', '-lc', 'echo hi']), 'running bash');
  assert.equal(commandLabel('really-long-executable-name-that-exceeds-limit.exe --flag'), 'running really-long-executable-name-t…');
  assert.ok(commandLabel('really-long-executable-name-that-exceeds-limit.exe --flag').length <= 'running '.length + 30);
});

test('toolLabel maps tool names and inputs to short phrases', () => {
  assert.equal(toolLabel('shell', { command: 'git status' }), 'running git status');
  assert.equal(toolLabel('write', { path: 'C:/src/App.tsx' }), 'editing App.tsx');
  assert.equal(toolLabel('edit', { filePath: '/home/me/a/b/index.js' }), 'editing index.js');
  assert.equal(toolLabel('edit', {}), 'editing files');
  assert.equal(toolLabel('read', { path: 'C:\\a\\config.json' }), 'reading config.json');
  assert.equal(toolLabel('webfetch', { url: 'https://example.com/docs' }), 'fetching example.com');
  assert.equal(toolLabel('webfetch', { url: 'not a url' }), 'fetching web content');
  assert.equal(toolLabel('grep', { pattern: 'x' }), 'searching the code');
  assert.equal(toolLabel('execute', { code: '1+1' }), 'running code');
  assert.equal(toolLabel('subagent', { description: 'explore DB schema' }), 'subagent: explore DB schema');
  assert.equal(toolLabel('subagent', {}), 'running a subagent');
  assert.equal(toolLabel('compress', {}), 'compacting context');
  assert.equal(toolLabel('openchamber_memory', {}), 'saving a memory');
  assert.equal(toolLabel('custom_tool', {}), 'custom tool');
  assert.equal(toolLabel('', {}), null);
});

test('dbPath and dataDir honor env overrides', () => {
  assert.equal(dbPath({ OPENCODE_DB: 'C:/x/opencode.db' }), 'C:/x/opencode.db');
  assert.equal(dataDir({ XDG_DATA_HOME: '/xdg' }), path.join('/xdg', 'opencode'));
  assert.equal(dataDir({ OPENCODE_DATA_DIR: '/data/oc' }), '/data/oc');
});

// --- database-backed tests ------------------------------------------------------

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-rpc-test-'));
  const file = path.join(dir, 'opencode.db');
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE session_v2 (
      id text PRIMARY KEY, parent_id text, title text, directory text, agent text, model text, metadata text,
      time_created integer, time_updated integer, time_idle integer, time_busy integer,
      tokens_input integer, tokens_output integer, tokens_reasoning integer, tokens_cache_read integer, tokens_cache_write integer,
      cost real, version text
    );
    CREATE TABLE session_message (id text PRIMARY KEY, session_id text, type text, seq integer, data text);
    CREATE TABLE session_part (message_id text, session_id text, ordinal integer, type text, call_id text, data text);
  `);
  return { dir, file, db };
}

const SESSION_COLS = 18;

function addSession(db, over = {}) {
  const s = {
    id: 'ses_oc_busy', parent_id: null, title: 'Fix the build', directory: OC_DIR, agent: 'Tester',
    model: JSON.stringify({ id: 'deepseek-v4.1-flash', providerID: 'opencode-go', variant: 'max' }),
    metadata: JSON.stringify({ openchamber: { turn: { durationMs: 5000 } } }),
    time_created: NOW - 3600_000, time_updated: NOW - 2000, time_idle: NOW - 60_000, time_busy: NOW - 5000,
    tokens_input: 1_000_000, tokens_output: 50_000, tokens_reasoning: 20_000,
    tokens_cache_read: 500, tokens_cache_write: 0, cost: 0.12, version: '2.6.7',
    ...over,
  };
  db.prepare(`INSERT INTO session_v2 (id,parent_id,title,directory,agent,model,metadata,time_created,time_updated,time_idle,time_busy,
    tokens_input,tokens_output,tokens_reasoning,tokens_cache_read,tokens_cache_write,cost,version)
    VALUES (${Array(SESSION_COLS).fill('?').join(',')})`).run(
    s.id, s.parent_id, s.title, s.directory, s.agent, s.model, s.metadata, s.time_created, s.time_updated, s.time_idle, s.time_busy,
    s.tokens_input, s.tokens_output, s.tokens_reasoning, s.tokens_cache_read, s.tokens_cache_write, s.cost, s.version,
  );
  return s;
}

const idleSession = (over = {}) => ({
  id: 'ses_oc_idle', parent_id: null, title: 'Notes', directory: '/home/me/work/notes', agent: 'build',
  model: JSON.stringify({ id: 'gpt-6.3-astra', providerID: 'openai' }),
  metadata: JSON.stringify({ permissions: { mode: 'ask' } }),
  time_created: NOW - 7200_000, time_updated: NOW - 4000, time_idle: NOW - 3000, time_busy: NOW - 30_000,
  tokens_input: 2000, tokens_output: 300, tokens_reasoning: 0,
  tokens_cache_read: 0, tokens_cache_write: 0, cost: 0.01, version: '2.6.7',
  ...over,
});

function addMessage(db, { id, session, type, seq, data = {} }) {
  db.prepare('INSERT INTO session_message (id, session_id, type, seq, data) VALUES (?,?,?,?,?)').run(id, session, type, seq, JSON.stringify(data));
}

function addPart(db, { message, session, ordinal, type, data }) {
  db.prepare('INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, data) VALUES (?,?,?,?,?,?)').run(message, session, ordinal, type, `call_${ordinal}`, JSON.stringify({ type, ...data }));
}

test('currentSession: busy OpenChamber session with a running shell tool', () => {
  const { dir, file, db } = makeDb();
  addSession(db);
  addMessage(db, { id: 'msg_u1', session: 'ses_oc_busy', type: 'user', seq: 1, data: { text: 'fix it' } });
  addMessage(db, { id: 'msg_a2', session: 'ses_oc_busy', type: 'assistant', seq: 2, data: { model: { id: 'deepseek-v4.1-flash' } } });
  addPart(db, { message: 'msg_a2', session: 'ses_oc_busy', ordinal: 1, type: 'reasoning', data: { text: 'hmm' } });
  addPart(db, { message: 'msg_a2', session: 'ses_oc_busy', ordinal: 2, type: 'tool', data: { name: 'shell', state: { status: 'running', input: { command: 'git status' } } } });
  db.close();

  const live = currentSession({ file, now: NOW });
  assert.ok(live);
  const s = live.state;
  assert.equal(s.sessionId, 'ses_oc_busy');
  assert.equal(s.client, 'OpenChamber');
  assert.equal(s.project, 'Fix the build');
  assert.equal(s.model, 'deepseek-v4.1-flash');
  assert.equal(s.variant, 'max');
  assert.equal(s.active, true);
  assert.equal(s.kind, 'tool');
  assert.deepEqual(s.tool, { label: 'running git status' });
  assert.deepEqual(s.tokens, { input: 1_000_000, output: 50_000, reasoning: 20_000, cacheRead: 500, cacheWrite: 0, total: 1_070_000 });
  assert.equal(s.turnStartedAt, NOW - 5000);
  assert.equal(s.turnCompletedAt, NOW - 60_000);
  assert.equal(s.sessionStartedAt, NOW - 3600_000);
  assert.equal(live.sessions.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('currentSession: classification of thinking, writing, compacting and digesting', () => {
  const cases = [
    {
      name: 'last user message → thinking',
      messages: [{ id: 'm1', type: 'user', seq: 1, data: { text: 'go' } }],
      parts: [],
      want: { kind: 'thinking', tool: null },
    },
    {
      name: 'assistant reasoning tail → thinking',
      messages: [{ id: 'm1', type: 'assistant', seq: 1, data: {} }],
      parts: [
        { ordinal: 1, type: 'text', data: { text: 'earlier' } },
        { ordinal: 2, type: 'reasoning', data: { text: 'thinking hard' } },
      ],
      want: { kind: 'thinking', tool: null },
    },
    {
      name: 'assistant text tail → responding',
      messages: [{ id: 'm1', type: 'assistant', seq: 1, data: {} }],
      parts: [
        { ordinal: 1, type: 'reasoning', data: { text: 'x' } },
        { ordinal: 2, type: 'text', data: { text: 'Here is the plan' } },
      ],
      want: { kind: 'writing', tool: null },
    },
    {
      name: 'running edit tool → editing label',
      messages: [{ id: 'm1', type: 'assistant', seq: 1, data: {} }],
      parts: [
        { ordinal: 1, type: 'reasoning', data: { text: 'x' } },
        { ordinal: 2, type: 'tool', data: { name: 'edit', state: { status: 'running', input: { filePath: 'C:\\repo\\src\\main.ts' } } } },
      ],
      want: { kind: 'tool', tool: { label: 'editing main.ts' } },
    },
    {
      name: 'completed tool tail → thinking (digesting output)',
      messages: [{ id: 'm1', type: 'assistant', seq: 1, data: {} }],
      parts: [
        { ordinal: 1, type: 'text', data: { text: 'old text' } },
        { ordinal: 2, type: 'tool', data: { name: 'shell', state: { status: 'completed', input: { command: 'ls' } } } },
      ],
      want: { kind: 'thinking', tool: null },
    },
    {
      name: 'compaction in progress → compacting',
      messages: [{ id: 'm1', type: 'compaction', seq: 1, data: { status: 'running' } }],
      parts: [],
      want: { kind: 'compacting', tool: null },
    },
    {
      name: 'finished compaction → null (still working)',
      messages: [{ id: 'm1', type: 'compaction', seq: 1, data: { status: 'completed' } }],
      parts: [],
      want: null,
    },
    {
      name: 'assistant message with no parts yet → thinking',
      messages: [{ id: 'm1', type: 'assistant', seq: 1, data: {} }],
      parts: [],
      want: { kind: 'thinking', tool: null },
    },
  ];

  for (const c of cases) {
    const { dir, file, db } = makeDb();
    addSession(db);
    for (const m of c.messages) addMessage(db, { ...m, session: 'ses_oc_busy' });
    for (const p of c.parts) addPart(db, { ...p, message: 'm1', session: 'ses_oc_busy' });
    db.close();
    const s = currentSession({ file, now: NOW }).state;
    assert.ok(s, c.name);
    assert.equal(s.active, true, c.name);
    const got = s.kind ? { kind: s.kind, tool: s.tool } : null;
    assert.deepEqual(got, c.want, c.name);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('currentSession: idle OpenCode session is picked and tagged OpenCode', () => {
  const { dir, file, db } = makeDb();
  addSession(db, idleSession());
  db.close();
  const s = currentSession({ file, now: NOW }).state;
  assert.equal(s.sessionId, 'ses_oc_idle');
  assert.equal(s.client, 'OpenCode');
  assert.equal(s.project, 'notes');
  assert.equal(s.active, false);
  assert.equal(s.kind, null);
  assert.equal(s.model, 'gpt-6.3-astra');
  assert.equal(s.variant, null);
  assert.equal(s.tokens.total, 2300);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('currentSession: busy beats a newer idle session, parent beats subagent children', () => {
  {
    const { dir, file, db } = makeDb();
    addSession(db); // busy, touched at NOW-2000
    addSession(db, idleSession({ time_updated: NOW - 500 })); // newer idle
    db.close();
    assert.equal(currentSession({ file, now: NOW }).state.sessionId, 'ses_oc_busy');
    fs.rmSync(dir, { recursive: true, force: true });
  }
  {
    const { dir, file, db } = makeDb();
    addSession(db, { id: 'ses_parent', time_updated: NOW - 3000 });
    addSession(db, { id: 'ses_child', parent_id: 'ses_parent', time_updated: NOW - 500, metadata: '{"openchamber":{}}' });
    db.close();
    assert.equal(currentSession({ file, now: NOW }).state.sessionId, 'ses_parent');
    fs.rmSync(dir, { recursive: true, force: true });
  }
  {
    // only a busy subagent → still shown
    const { dir, file, db } = makeDb();
    addSession(db, { id: 'ses_child', parent_id: 'ses_gone', time_updated: NOW - 500 });
    db.close();
    assert.equal(currentSession({ file, now: NOW }).state.sessionId, 'ses_child');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('currentSession: stale idle sessions clear, long silent busy turns stay', () => {
  {
    const { dir, file, db } = makeDb();
    addSession(db, idleSession());
    db.close();
    const live = currentSession({ file, now: NOW + 11 * 60_000 });
    assert.equal(live.state, null);
    assert.equal(live.path, file);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  {
    // a build running for 40 minutes with no writes: time_updated is old, still busy
    const { dir, file, db } = makeDb();
    addSession(db, { time_updated: NOW - 40 * 60_000, time_busy: NOW - 40 * 60_000, time_idle: NOW - 50 * 60_000 });
    db.close();
    const s = currentSession({ file, now: NOW }).state;
    assert.equal(s.sessionId, 'ses_oc_busy');
    assert.equal(s.active, true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  {
    // stale idle session far outside the window is not even returned in rows
    const { dir, file, db } = makeDb();
    addSession(db, idleSession({ time_updated: NOW - 3600_000 }));
    db.close();
    const live = currentSession({ file, now: NOW });
    assert.equal(live.state, null);
    assert.equal(live.sessions.length, 0);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('currentSession: missing database → null; custom stale window respected', () => {
  assert.equal(currentSession({ file: path.join(os.tmpdir(), 'openchamber-rpc-no-such-dir', 'nope.db') }), null);

  const { dir, file, db } = makeDb();
  addSession(db, idleSession({ time_updated: NOW - 4 * 60_000 }));
  db.close();
  assert.ok(currentSession({ file, now: NOW, staleMin: 10 }).state);
  assert.equal(currentSession({ file, now: NOW, staleMin: 2 }).state, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pickSession and readState work on plain row objects', () => {
  const row = {
    id: 'ses_x', parent_id: null, title: 'T', directory: 'C:/work/app', agent: null,
    model: '{"id":"glm-4.6"}', metadata: '{}',
    time_created: NOW - 1000, time_updated: NOW - 100, time_idle: NOW - 500, time_busy: null,
    tokens_input: 1, tokens_output: 2, tokens_reasoning: 3, tokens_cache_read: 4, tokens_cache_write: 5, cost: 0, version: '2.6.7',
  };
  assert.equal(pickSession([row], { now: NOW, staleMs: 600_000 }), row);
  assert.equal(pickSession([], { now: NOW }), null);
  assert.equal(pickSession(null, { now: NOW }), null);
  // readState needs a db handle for busy sessions only; an idle row never touches it
  const s = readState(null, row, NOW);
  assert.equal(s.active, false);
  assert.equal(s.client, 'OpenCode');
  assert.equal(s.project, 'app');
  assert.equal(s.kind, null);
  assert.equal(s.tokens.total, 6);
  assert.equal(s.turnStartedAt, null);
  assert.equal(s.turnCompletedAt, NOW - 500);
});
