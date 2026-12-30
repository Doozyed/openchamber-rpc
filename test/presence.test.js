import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  prettyModel, fmtCompact, fmtDuration, projectOf, clientName, brandOf, statusOf, toolLabel,
  idleFrames, buildActivity, sanitizeActivity, throttleDecision, reconnectPlan, activityErrorKind,
} from '../src/presence.js';

const CFG = {
  appName: 'auto',
  private: false,
  showElapsed: true,
  rotationMs: 12000,
  buttons: [],
  images: {
    openchamber: { idle: 'https://x/oc-idle.png', thinking: 'https://x/oc-thinking.gif', working: 'https://x/oc-working.gif' },
    opencode: { idle: 'https://x/code-idle.png', thinking: 'https://x/code-thinking.gif', working: 'https://x/code-working.gif' },
  },
};

const T = Date.UTC(2026, 11, 30, 12, 0, 0);
const baseState = (over = {}) => ({
  client: 'OpenChamber',
  project: 'Vexia Bot',
  model: 'deepseek-v4.1-flash',
  variant: 'max',
  active: true,
  kind: 'tool',
  tool: { label: 'running git status' },
  turnStartedAt: T - 60_000,
  turnCompletedAt: null,
  lastEventAt: T,
  sessionStartedAt: T - 3_600_000,
  tokens: { input: 1_554_937, output: 106_514, reasoning: 139_348, cacheRead: 52_024_832, cacheWrite: 0, total: 1_800_799 },
  ...over,
});

test('prettyModel humanizes model slugs for every brand', () => {
  assert.equal(prettyModel('deepseek-v4.1-flash'), 'DeepSeek V4.1 Flash');
  assert.equal(prettyModel('gpt-6.3-astra'), 'GPT-6.3 Astra');
  assert.equal(prettyModel('claude-opus-4-5'), 'Claude Opus 4 5');
  assert.equal(prettyModel('glm-4.6'), 'GLM 4.6');
  assert.equal(prettyModel('o3'), 'o3');
  assert.equal(prettyModel('mystery-model'), 'mystery-model');
  assert.equal(prettyModel(''), null);
  assert.equal(prettyModel(null), null);
});

test('fmtCompact and fmtDuration', () => {
  assert.equal(fmtCompact(812), '812');
  assert.equal(fmtCompact(59320), '59.3k');
  assert.equal(fmtCompact(424130880), '424.1M');
  assert.equal(fmtCompact(1500000000), '1.5B');
  assert.equal(fmtCompact(null), null);
  assert.equal(fmtDuration(0), '<1m');
  assert.equal(fmtDuration(45 * 60000), '45m');
  assert.equal(fmtDuration(134 * 60000), '2h 14m');
  assert.equal(fmtDuration(72 * 3600000), '3d');
});

test('projectOf handles windows and posix paths', () => {
  assert.equal(projectOf('C:\\Users\\x\\source\\repos\\Vexia Bot'), 'Vexia Bot');
  assert.equal(projectOf('C:\\Users\\x\\source\\repos\\Vexia Bot\\'), 'Vexia Bot');
  assert.equal(projectOf('/home/x/work/app'), 'app');
  assert.equal(projectOf(''), null);
  assert.equal(projectOf(null), null);
});

test('clientName / brandOf default to OpenChamber', () => {
  assert.equal(clientName(baseState()), 'OpenChamber');
  assert.equal(brandOf(baseState()), 'openchamber');
  const oc = baseState({ client: 'OpenCode' });
  assert.equal(clientName(oc), 'OpenCode');
  assert.equal(brandOf(oc), 'opencode');
  assert.equal(clientName({}), 'OpenChamber');
  assert.equal(brandOf(null), 'openchamber');
});

test('statusOf maps state to idle / thinking / working', () => {
  assert.equal(statusOf(null), 'idle');
  assert.equal(statusOf(baseState({ active: false })), 'idle');
  assert.equal(statusOf(baseState({ kind: 'thinking' })), 'thinking');
  assert.equal(statusOf(baseState({ kind: 'tool' })), 'working');
  assert.equal(statusOf(baseState({ kind: 'writing' })), 'working');
  assert.equal(statusOf(baseState({ kind: 'compacting' })), 'working');
  assert.equal(statusOf(baseState({ kind: null })), 'working');
});

test('toolLabel prefers the live tool, then the kind', () => {
  assert.equal(toolLabel(baseState()), 'running git status');
  assert.equal(toolLabel(baseState({ tool: null, kind: 'writing' })), 'responding');
  assert.equal(toolLabel(baseState({ tool: null, kind: 'compacting' })), 'compacting context');
  assert.equal(toolLabel(baseState({ tool: null, kind: 'thinking' })), null);
  assert.equal(toolLabel(null), null);
});

test('buildActivity: working card for OpenChamber', () => {
  const a = buildActivity(baseState(), CFG, T);
  assert.equal(a.name, 'OpenChamber');
  assert.equal(a.details, 'Working in Vexia Bot');
  assert.equal(a.state, 'DeepSeek V4.1 Flash · running git status');
  assert.equal(a.largeImageKey, 'https://x/oc-working.gif');
  assert.equal(a.largeImageText, 'DeepSeek V4.1 Flash · max effort · 1.8M tokens');
  assert.equal(a.startTimestamp, T - 60_000);
});

test('buildActivity: OpenCode uses its own name and icons', () => {
  const oc = baseState({ client: 'OpenCode', kind: 'thinking', tool: null, project: 'notes' });
  const a = buildActivity(oc, CFG, T);
  assert.equal(a.name, 'OpenCode');
  assert.equal(a.details, 'Thinking in notes');
  assert.equal(a.state, 'DeepSeek V4.1 Flash · max effort');
  assert.equal(a.largeImageKey, 'https://x/code-thinking.gif');
  assert.equal(a.largeImageText, 'Reasoning with DeepSeek V4.1 Flash');

  const w = buildActivity({ ...oc, kind: 'writing' }, CFG, T);
  assert.equal(w.state, 'DeepSeek V4.1 Flash · responding');
  assert.equal(w.largeImageKey, 'https://x/code-working.gif');
});

test('buildActivity: appName auto follows the client, any other string overrides it', () => {
  assert.equal(buildActivity(baseState(), { ...CFG, appName: 'Auto' }, T).name, 'OpenChamber');
  assert.equal(buildActivity(baseState({ client: 'OpenCode' }), { ...CFG, appName: 'auto' }, T).name, 'OpenCode');
  assert.equal(buildActivity(baseState(), { ...CFG, appName: 'My Agent' }, T).name, 'My Agent');
  assert.equal(buildActivity(baseState(), { ...CFG, appName: '' }, T).name, 'OpenChamber');
});

test('idle frames rotate between project and token stats', () => {
  const idle = baseState({ active: false, kind: null, tool: null, turnCompletedAt: T - 1000 });
  const f0 = buildActivity(idle, CFG, T);
  assert.equal(f0.details, 'Idle in Vexia Bot');
  assert.equal(f0.state, 'DeepSeek V4.1 Flash · max effort');
  assert.equal(f0.largeImageKey, 'https://x/oc-idle.png');
  assert.equal(f0.largeImageText, '1.8M tokens in this chat');
  assert.equal(f0.startTimestamp, undefined); // idle card shows no timer

  const f1 = buildActivity(idle, CFG, T - 1000 + 12000 + 10);
  assert.equal(f1.details, 'This chat · 1.8M tokens');
  assert.equal(f1.state, '1.6M in · 106.5k out · 139.3k thinking');
  assert.equal(f1.largeImageText, 'DeepSeek V4.1 Flash · max effort');
  assert.equal(f1.startTimestamp, undefined);

  const frames = idleFrames(idle, CFG);
  assert.equal(frames.length, 2);
});

test('idle card without tokens has a single frame and private mode hides names', () => {
  const state = baseState({ active: false, kind: null, tool: null, tokens: { total: 0 }, turnCompletedAt: T });
  assert.equal(idleFrames(state, CFG).length, 1);
  const a = buildActivity(state, { ...CFG, private: true }, T);
  assert.equal(a.details, 'Idle in OpenChamber');
  assert.equal(a.state, 'DeepSeek V4.1 Flash · max effort');
  assert.equal(a.startTimestamp, undefined);
});

test('working idle fallback: startTimestamp falls back to session start; showElapsed:false drops it', () => {
  const state = baseState({ turnStartedAt: null });
  assert.equal(buildActivity(state, CFG, T).startTimestamp, T - 3_600_000);
  assert.equal(buildActivity(state, { ...CFG, showElapsed: false }, T).startTimestamp, undefined);
  assert.equal(buildActivity(baseState({ model: '', variant: null }), CFG, T).state, 'OpenChamber · running git status');
});

test('buildActivity returns null without state and carries at most two buttons', () => {
  assert.equal(buildActivity(null, CFG, T), null);
  const buttons = [
    { label: 'A', url: 'https://a.example' },
    { label: 'B', url: 'https://b.example' },
    { label: 'C', url: 'https://c.example' },
  ];
  const a = buildActivity(baseState(), { ...CFG, buttons }, T);
  assert.equal(a.buttons.length, 2);
  assert.equal(buildActivity(baseState(), CFG, T).buttons, undefined);
});

test('sanitizeActivity clamps and drops bad fields instead of failing the card', () => {
  const s = sanitizeActivity({
    name: ' OpenChamber ',
    details: 'x'.repeat(200),
    state: 'a',
    largeImageKey: 'https://x/i.gif',
    largeImageText: '',
    smallImageText: 'orphan',
    type: 99,
    startTimestamp: -5,
    buttons: [
      { label: 'ok', url: 'https://ok.example' },
      { label: 'bad', url: 'javascript:alert(1)' },
      { label: 'y'.repeat(40), url: 'https://long.example/' + 'z'.repeat(600) },
    ],
  });
  assert.equal(s.name, 'OpenChamber');
  assert.equal(s.details.length, 128);
  assert.equal(s.state, undefined);
  assert.equal(s.largeImageKey, 'https://x/i.gif');
  assert.equal(s.largeImageText, undefined);
  assert.equal(s.smallImageText, undefined);
  assert.equal(s.type, undefined);
  assert.equal(s.startTimestamp, undefined);
  assert.deepEqual(s.buttons, [{ label: 'ok', url: 'https://ok.example' }]);
});

test('sanitizeActivity counts code points, not UTF-16 units', () => {
  const emoji = '😀'.repeat(140);
  const s = sanitizeActivity({ details: emoji });
  assert.equal(Array.from(s.details).length, 128);
  assert.equal(sanitizeActivity({ name: '😀' }).name, undefined); // one code point < 2
});

test('throttleDecision: send, skip, gap, window cap, keepalive', () => {
  assert.equal(throttleDecision({ hash: 'a', lastSentHash: null, lastSentAt: 0, now: 1000, gapMs: 4000, recentSends: [], windowMs: 20000, maxPerWindow: 4 }).action, 'send');
  assert.equal(throttleDecision({ hash: 'a', lastSentHash: 'a', lastSentAt: 1000, now: 2000, gapMs: 4000, recentSends: [1000], windowMs: 20000, maxPerWindow: 4, keepaliveMs: 60000 }).action, 'skip');
  const keep = throttleDecision({ hash: 'a', lastSentHash: 'a', lastSentAt: 1000, now: 61000, gapMs: 4000, recentSends: [1000], windowMs: 20000, maxPerWindow: 4, keepaliveMs: 60000 });
  assert.equal(keep.action, 'send');
  const gap = throttleDecision({ hash: 'b', lastSentHash: 'a', lastSentAt: 1000, now: 2000, gapMs: 4000, recentSends: [1000], windowMs: 20000, maxPerWindow: 4 });
  assert.deepEqual(gap, { action: 'defer', waitMs: 3000 });
  const cap = throttleDecision({ hash: 'b', lastSentHash: 'a', lastSentAt: 19000, now: 19500, gapMs: 0, recentSends: [1000, 5000, 9000, 12000], windowMs: 20000, maxPerWindow: 4 });
  assert.equal(cap.action, 'defer');
  assert.equal(cap.waitMs, 1500); // oldest of the last 4 leaves the window at 21000
});

test('reconnectPlan backs off and caps, faster when Discord is absent', () => {
  const first = reconnectPlan({ delayMs: 0, absent: false, rand: 0 });
  assert.equal(first.nextDelayMs, 10000);
  assert.equal(first.waitMs, 3500);
  const absent = reconnectPlan({ delayMs: 0, absent: true, rand: 1 });
  assert.equal(absent.nextDelayMs, 10000);
  assert.equal(absent.waitMs, 6500);
  const capped = reconnectPlan({ delayMs: 999999, absent: false, rand: 0.5 });
  assert.equal(capped.nextDelayMs, 60000);
  assert.equal(capped.waitMs, 60000);
  const low = reconnectPlan({ delayMs: 999999, absent: true, rand: 0.5 });
  assert.equal(low.nextDelayMs, 15000);
});

test('activityErrorKind classifies discord codes and socket errors', () => {
  assert.equal(activityErrorKind({ code: 4000 }), 'discord:4000');
  assert.equal(activityErrorKind({ code: 'ENOTCONN' }), 'enotconn');
  assert.equal(activityErrorKind({ code: 'ETIMEDOUT' }), 'timeout');
  assert.equal(activityErrorKind(new Error('x')), 'other');
});
