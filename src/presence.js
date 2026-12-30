// Pure presence helpers for openchamber-rpc: state → Discord activity, plus the
// write-pacing and reconnect helpers. No I/O here so everything is unit-testable.
// The pacing/reconnect helpers are adapted from rar-file/claude-rpc (MIT).

// --- formatting -------------------------------------------------------------

const MODEL_BRANDS = {
  deepseek: 'DeepSeek', claude: 'Claude', gemini: 'Gemini', llama: 'Llama', mistral: 'Mistral',
  qwen: 'Qwen', kimi: 'Kimi', glm: 'GLM', minimax: 'MiniMax', grok: 'Grok', gpt: 'GPT',
};

const title = (w) => w[0].toUpperCase() + w.slice(1);

// "deepseek-v4.1-flash" → "DeepSeek V4.1 Flash", "gpt-6.3-astra" → "GPT-6.3 Astra";
// unknown shapes pass through unchanged; empty → null.
export function prettyModel(model) {
  const s = String(model ?? '').trim();
  if (!s) return null;
  const gpt = s.match(/^gpt[-_ ]?(\d[\w.]*)(?:[-_ ](.+))?$/i);
  if (gpt) {
    const tail = gpt[2] ? ' ' + gpt[2].split(/[-_ ]+/).filter(Boolean).map(title).join(' ') : '';
    return `GPT-${gpt[1]}${tail}`;
  }
  const parts = s.split(/[-_ ]+/).filter(Boolean);
  const brand = MODEL_BRANDS[parts[0].toLowerCase()];
  if (brand) return [brand, ...parts.slice(1).map(title)].join(' ');
  return s;
}

// 812 → "812", 59320 → "59.3k", 424130880 → "424.1M"
export function fmtCompact(n) {
  if (n == null || !Number.isFinite(Number(n))) return null;
  const v = Number(n);
  if (v < 1000) return String(Math.round(v));
  if (v < 1e6) return (v / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
  if (v < 1e9) return (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  return (v / 1e9).toFixed(2).replace(/\.?0+$/, '') + 'B';
}

// 8040000 → "2h 14m", 2700000 → "45m", negative → "<1m"
export function fmtDuration(ms) {
  const min = Math.floor(Math.max(0, ms) / 60000);
  if (min < 1) return '<1m';
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h < 24) return m ? `${h}h ${m}m` : `${h}h`;
  const d = Math.floor(h / 24), hh = h % 24;
  return hh ? `${d}d ${hh}h` : `${d}d`;
}

export function projectOf(cwd) {
  const s = String(cwd ?? '').replace(/[\\/]+$/, '');
  const base = s.split(/[\\/]/).filter(Boolean).pop();
  return base || null;
}

// --- session state → status -------------------------------------------------

export function brandOf(state) {
  return state && state.client === 'OpenCode' ? 'opencode' : 'openchamber';
}

export function clientName(state) {
  return state && state.client === 'OpenCode' ? 'OpenCode' : 'OpenChamber';
}

// What the session is doing right now.
export function statusOf(state) {
  if (!state || !state.active) return 'idle';
  return state.kind === 'thinking' ? 'thinking' : 'working';
}

export function toolLabel(state) {
  if (state && state.tool && state.tool.label) return state.tool.label;
  if (state && state.kind === 'compacting') return 'compacting context';
  if (state && state.kind === 'writing') return 'responding';
  return null;
}

const join = (parts) => parts.filter((p) => p != null && p !== '').join(' · ');

// Idle frames rotate every `rotationMs` so a resting card still has something to say.
export function idleFrames(state, cfg) {
  const client = clientName(state);
  const project = cfg.private ? client : (state.project || client);
  const model = prettyModel(state.model) || client;
  const variant = state.variant ? String(state.variant) : '';
  const tokens = state.tokens || {};
  const frames = [];

  frames.push({
    details: `Idle in ${project}`,
    state: join([model, variant ? `${variant} effort` : null]),
    largeImageText: tokens.total ? `${fmtCompact(tokens.total)} tokens in this chat` : model,
  });

  if (tokens.total) {
    frames.push({
      details: `This chat · ${fmtCompact(tokens.total)} tokens`,
      state: join([
        tokens.input ? `${fmtCompact(tokens.input)} in` : null,
        tokens.output ? `${fmtCompact(tokens.output)} out` : null,
        tokens.reasoning ? `${fmtCompact(tokens.reasoning)} thinking` : null,
      ]),
      largeImageText: join([model, variant ? `${variant} effort` : null]),
    });
  }
  return frames;
}

// Build the Discord activity for the current state, or null when there is none.
export function buildActivity(state, cfg, now = Date.now()) {
  if (!state) return null;
  const status = statusOf(state);
  const client = clientName(state);
  const project = cfg.private ? client : (state.project || client);
  const model = prettyModel(state.model) || client;
  const variant = state.variant ? String(state.variant) : '';
  const images = (cfg.images && (cfg.images[brandOf(state)] || cfg.images)) || {};
  const tokens = state.tokens || {};
  const customName = typeof cfg.appName === 'string' ? cfg.appName.trim() : '';
  const name = customName && customName.toLowerCase() !== 'auto' ? customName : client;

  const a = { name };
  let largeText = '';

  if (status === 'working') {
    a.details = `Working in ${project}`;
    a.state = join([model, toolLabel(state) || 'working']);
    a.largeImageKey = images.working || images.idle;
    largeText = join([model, variant ? `${variant} effort` : null, tokens.total ? `${fmtCompact(tokens.total)} tokens` : null]);
  } else if (status === 'thinking') {
    a.details = `Thinking in ${project}`;
    a.state = join([model, variant ? `${variant} effort` : null]);
    a.largeImageKey = images.thinking || images.idle;
    largeText = `Reasoning with ${model}`;
  } else {
    const frames = idleFrames(state, cfg);
    const rot = Math.max(1000, Number(cfg.rotationMs) || 12000);
    const since = state.turnCompletedAt || state.lastEventAt || now;
    const frame = frames.length > 1 ? frames[Math.floor(Math.max(0, now - since) / rot) % frames.length] : frames[0];
    a.details = frame.details;
    a.state = frame.state;
    a.largeImageKey = images.idle;
    largeText = frame.largeImageText;
  }
  if (largeText) a.largeImageText = largeText;

  const startedAt = state.turnStartedAt || state.sessionStartedAt;
  if (cfg.showElapsed !== false && status !== 'idle' && Number.isFinite(startedAt) && startedAt > 0 && startedAt <= now) {
    a.startTimestamp = startedAt;
  }
  if (Array.isArray(cfg.buttons) && cfg.buttons.length) a.buttons = cfg.buttons.slice(0, 2);
  return a;
}

// --- Discord payload hygiene -------------------------------------------------

// Discord rejects a whole SET_ACTIVITY over one bad field (text under 2 chars,
// a button without an http(s) url, …). Clamp/drop field by field so one empty
// value can't blank the card. Lengths count code points so an emoji on the cut
// boundary isn't split into half a surrogate pair.
const TEXT_FIELDS = ['details', 'state', 'largeImageText', 'smallImageText'];
const IMAGE_FIELDS = ['largeImageKey', 'smallImageKey'];
const RPC_ACTIVITY_TYPES = new Set([0, 2, 3, 5]);
const clampCp = (s, n) => { const a = Array.from(String(s)); return a.length > n ? a.slice(0, n).join('') : String(s); };
const posInt = (n) => Number.isInteger(n) && n > 0;

export function sanitizeActivity(activity) {
  const a = { ...activity };
  if (a.name != null) {
    const n = clampCp(String(a.name).trim(), 128);
    if (Array.from(n).length < 2) delete a.name; else a.name = n;
  }
  for (const k of IMAGE_FIELDS) {
    if (a[k] == null) continue;
    const v = String(a[k]).trim();
    if (!v || v.length > 256) delete a[k]; else a[k] = v;
  }
  if (!a.smallImageKey) delete a.smallImageText;
  if (a.type != null && !RPC_ACTIVITY_TYPES.has(a.type)) delete a.type;
  if (a.startTimestamp != null && !posInt(a.startTimestamp)) delete a.startTimestamp;
  for (const k of TEXT_FIELDS) {
    if (a[k] == null) continue;
    const v = clampCp(String(a[k]).trim(), 128);
    if (Array.from(v).length < 2) delete a[k]; else a[k] = v;
  }
  if (Array.isArray(a.buttons)) {
    const b = a.buttons
      .map((x) => ({ label: clampCp(String(x?.label ?? '').trim(), 32), url: String(x?.url ?? '').trim() }))
      .filter((x) => x.label && /^https?:\/\/\S+$/i.test(x.url) && x.url.length <= 512)
      .slice(0, 2);
    if (b.length) a.buttons = b; else delete a.buttons;
  }
  return a;
}

// --- write pacing / reconnect ------------------------------------------------

// Discord hard-limits activity writes (~5 per 20s) and empties the presence if
// you push past it. 'skip' = identical to what's already on the wire, 'send' =
// write now, 'defer' = inside the gap or window cap, try again in waitMs.
export function throttleDecision({ hash, lastSentHash, lastSentAt, now, gapMs, flushPending = false, recentSends, windowMs, maxPerWindow, keepaliveMs = 0 }) {
  if (hash === lastSentHash) {
    const due = keepaliveMs > 0 && lastSentAt > 0 && now - lastSentAt >= keepaliveMs;
    if (!due) return { action: 'skip', waitMs: 0 };
  }
  let waitMs = lastSentAt > 0 ? Math.max(0, lastSentAt + gapMs - now) : 0;
  if (maxPerWindow && windowMs && Array.isArray(recentSends)) {
    const inWindow = recentSends.filter((t) => t > now - windowMs);
    if (inWindow.length >= maxPerWindow) {
      const oldest = inWindow[inWindow.length - maxPerWindow];
      waitMs = Math.max(waitMs, oldest + windowMs - now);
    }
  }
  if (waitMs === 0 && !flushPending) return { action: 'send', waitMs: 0 };
  return { action: 'defer', waitMs };
}

// No socket at all (Discord closed) retries fast — a probe is cheap and people
// open Discord after the tool. A socket that answered then failed backs off.
export const RECONNECT_BASE_MS = 5_000;
export const RECONNECT_CAP_MS = 60_000;
export const RECONNECT_ABSENT_CAP_MS = 15_000;
export function reconnectPlan({ delayMs, absent, rand = Math.random() }) {
  const cap = absent ? RECONNECT_ABSENT_CAP_MS : RECONNECT_CAP_MS;
  const step = Math.min(cap, Math.max(RECONNECT_BASE_MS, delayMs || 0));
  return {
    waitMs: Math.round(step * (0.7 + rand * 0.6)),
    nextDelayMs: Math.min(cap, step * 2),
  };
}

export function activityErrorKind(e) {
  const code = e && e.code;
  if (code === 'ETIMEDOUT') return 'timeout';
  if (typeof code === 'number' && Number.isInteger(code)) return `discord:${code}`;
  if (typeof code === 'string' && /^E[A-Z_]{2,20}$/.test(code)) return code.toLowerCase();
  return 'other';
}
