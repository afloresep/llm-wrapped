// The opt-in Community Matrix: a 2D scatter of every compass someone chose to plot, plus a few
// leaderboards. Everything here except fetchMatrix / submitMatrix / deleteMatrix is a pure function
// (no DOM, no network) so it runs in Node tests and in the page alike.
//
// Privacy contract: nothing in this module runs on page load. The three network calls are made only
// from the Matrix view, after the person opens it or presses "Plot me on the Matrix", and only to
// MATRIX_API. A submission is the ~20 summary numbers built by buildSubmission(): no prompts, no
// paths, no repo or project names, no model list.
import { COMPASSES } from './cards.js';
import { cleanHandle } from './hash.js';
import { MATRIX_API } from './matrix-config.js';

export const MATRIX_YEAR = 2026;
export const MATRIX_SOURCES = ['cli', 'export', 'memory'];
export const PROVIDERS = ['Claude', 'Codex', 'Antigravity', 'OpenCode', 'Gemini', 'Grok', 'Pi', 'ChatGPT', 'Other'];
export const SITE = 'wrapped.afloresep.com';
const ID_KEY = 'llm-wrapped-matrix-id';
const SUB_KEY = 'llm-wrapped-matrix-sub';
const ANON_KEY = 'llm-wrapped-matrix-anon';
const MAX_POINTS = 5000;
/** The Worker plots at most this many (most recent) dots per source filter. */
export const SERVER_POINT_CAP = 2500;
/** Byte budgets for API responses, enforced while streaming, before JSON.parse. */
export const MATRIX_MAX_BYTES = 1_500_000;
export const SMALL_MAX_BYTES = 16_384;
/** The only median keys read from the API. */
export const MEDIAN_KEYS = ['command_x', 'command_y', 'scale_x', 'scale_y', 'loyalty_x', 'loyalty_y', 'spend_usd', 'swear_per_100', 'politeness_ratio'];
const LEADERBOARD_ROWS = 10;

/**
 * The viewer's three compasses and the API field each one is stored under. The Worker calls them
 * command / scale / loyalty; the cards call them command / vibe / stack.
 */
export const MATRIX_COMPASSES = { command: 'command', vibe: 'scale', stack: 'loyalty' };
const API_TO_APP = Object.fromEntries(Object.entries(MATRIX_COMPASSES).map(([app, api]) => [api, app]));
/** Accepts either name ('vibe' or 'scale') and returns both. */
export function compassKeys(key) {
  const app = MATRIX_COMPASSES[key] ? key : API_TO_APP[key] ?? 'command';
  return { app, api: MATRIX_COMPASSES[app] };
}
/** Readable axis ends, for sentences ("further toward Micromanager"). */
const AXIS_WORDS = {
  command: { left: 'Vibe Coder', right: 'Micromanager', top: 'Boss', bottom: 'Polite' },
  vibe: { left: 'Nerd', right: 'Shipper', top: 'Unhinged', bottom: 'Touches Grass' },
  stack: { left: 'Research / Infra', right: 'SaaS / Product', top: 'Day-1 Chaser', bottom: 'Loyalist' },
};
export const SOURCE_TAG = { cli: 'CLI', export: 'Export', memory: 'Memory' };

// ───────────────────────────── small helpers ─────────────────────────────
/** Text and attribute escaping for HTML and SVG (XML) alike. */
export const xml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const finite = (v) => {
  const n = typeof v === 'number' || typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, finite(v)));
const round = (v, digits = 0) => {
  const f = 10 ** digits;
  return Math.round(finite(v) * f) / f;
};
const r1 = (n) => Math.round(n * 10) / 10;
const str = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n) : '');
const int = (n) => Math.round(finite(n)).toLocaleString('en-US');
const median = (values) => {
  const a = values.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return 0;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};

/** "$4,933", "$12.4K", "$1.2M" */
export function money(n) {
  const v = finite(n);
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e5) return `$${Math.round(v / 1e3)}K`;
  return `$${int(v)}`;
}
/** Millions of tokens to "6.21B", "573M", "4.2M". */
export function tokensM(m) {
  const v = finite(m);
  if (v >= 1000) return `${(v / 1000).toFixed(2)}B`;
  if (v >= 10) return `${Math.round(v)}M`;
  return `${v.toFixed(1)}M`;
}

// ───────────────────────────── this browser's identity (localStorage, never sent unless you submit) ─────────────────────────────
let memoryId = null; // when storage is blocked (Safari private mode), the id lives for this tab only
let memorySub = null;
let memoryAnon = null;
function storage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}
function read(key) {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
function write(key, value) {
  try {
    const s = storage();
    if (!s) return;
    if (value == null) s.removeItem(key);
    else s.setItem(key, value);
  } catch { /* private mode */ }
}
const HEX32 = /^[0-9a-f]{32}$/;
const POINT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A random 32-character hex token that lets this browser update or remove its own dot. */
export function getClientId() {
  const saved = read(ID_KEY);
  if (saved && HEX32.test(saved)) return saved;
  if (memoryId) return memoryId;
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  memoryId = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  write(ID_KEY, memoryId);
  return memoryId;
}
/** The id of the dot this browser plotted, or null. */
export function getSubmittedId() {
  const saved = read(SUB_KEY) ?? memorySub;
  return saved && POINT_ID.test(saved) ? saved : null;
}
export const hasSubmitted = () => getSubmittedId() !== null;
/**
 * Whether this browser can keep its removal key after the tab closes. False in private mode or
 * when site storage is blocked: then the dot can only be removed from this tab.
 */
export function canPersistClientId() {
  try {
    const s = storage();
    if (!s) return false;
    const probe = `${ID_KEY}-probe`;
    s.setItem(probe, '1');
    const ok = s.getItem(probe) === '1';
    s.removeItem(probe);
    return ok;
  } catch {
    return false;
  }
}
/** The visibility last chosen when plotting (true: anonymous). Defaults to showing the handle. */
export function getAnonPreference() {
  const saved = read(ANON_KEY) ?? memoryAnon;
  return saved === 'true';
}
export function setAnonPreference(anonymous) {
  memoryAnon = anonymous ? 'true' : 'false';
  write(ANON_KEY, memoryAnon);
}
/** Remember (or with null, forget) the dot this browser plotted. */
export function setSubmitted(id) {
  const value = id != null && POINT_ID.test(String(id)) ? String(id) : null;
  memorySub = value;
  write(SUB_KEY, value);
}

// ───────────────────────────── view -> submission ─────────────────────────────
/** 'memory' for an assistant's estimate from chat memory, 'export' for a chat export, else 'cli'. */
export function detectSource(view) {
  if (view?.is_memory_estimate || view?.webExport?.memoryEstimate) return 'memory';
  if (view?.web || view?.webExport) return 'export';
  return 'cli';
}

/** Map a provider label or chat source onto the Worker's allowlist. */
export function normalizeProvider(label) {
  const s = String(label ?? '').toLowerCase();
  if (!s) return 'Other';
  if (/chatgpt|openai|gpt/.test(s)) return 'ChatGPT';
  if (/codex/.test(s)) return 'Codex';
  if (/claude|anthropic/.test(s)) return 'Claude';
  if (/antigravity/.test(s)) return 'Antigravity';
  if (/opencode/.test(s)) return 'OpenCode';
  if (/gemini|google/.test(s)) return 'Gemini';
  if (/grok|xai/.test(s)) return 'Grok';
  if (s === 'pi' || s.includes('pi-coding-agent')) return 'Pi';
  return 'Other';
}

const point = (c) => ({ x: r1(clamp(c?.x, -10, 10)) || 0, y: r1(clamp(c?.y, -10, 10)) || 0, archetype: str(c?.archetype, 48) });
const quadrantOf = ({ x, y }) => `${y >= 0 ? 'top' : 'bottom'}-${x < 0 ? 'left' : 'right'}`;
/**
 * A compass position for the wire. The archetype is always the quadrant of the rounded (x, y)
 * that is actually sent, exactly as the Worker derives it, so the two can never disagree.
 */
function wirePoint(c, app) {
  const pt = point(c);
  return { ...pt, archetype: COMPASSES[app].quadrants[quadrantOf(pt)] };
}

const RESERVED = new Set(['admin', 'administrator', 'root', 'system', 'moderator', 'mod', 'support', 'staff', 'null', 'undefined', 'anonymous', 'anon', 'llmwrapped', 'llm_wrapped']);
/**
 * A handle the Matrix accepts: '@' and 1-30 letters, digits or underscores, not a reserved name.
 * Returns '@name', null for empty, or undefined when it would be refused.
 */
export function matrixHandle(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'string' || raw.length > 31) return undefined;
  const t = raw.trim();
  if (t === '' || t === '@') return null;
  const name = t.startsWith('@') ? t.slice(1) : t;
  if (!/^[A-Za-z0-9_]{1,30}$/.test(name) || RESERVED.has(name.toLowerCase())) return undefined;
  return `@${name}`;
}

/**
 * The exact body of POST /api/submit, built from the share view (unpackShare output).
 * @param {object} view
 * @param {{handle?: string|null, anonymous?: boolean, clientId: string, year?: number}} options
 */
export function buildSubmission(view, { handle, anonymous = false, clientId, year } = {}) {
  if (!view?.compass) throw new Error('nothing to plot: load your own cards first');
  const T = view.totals ?? {};
  const talk = view.talk ?? null;
  const source = detectSource(view);
  const lead = view.providers?.[0]?.label ?? (source === 'cli' ? null : view.web?.source);
  const count = (v, max = 500000) => Math.round(clamp(v, 0, max)); // whole numbers within the Worker's bounds
  const prompts = count(talk?.prompts_audited || T.human_prompts || view.web?.user_messages || 0, 2000000);
  const cap = Math.max(prompts * 2, 50); // the Worker refuses counts that cannot fit in the prompts
  return {
    year: Number.isInteger(year) ? year : Number.isInteger(view.year) ? view.year : MATRIX_YEAR,
    handle: anonymous ? null : matrixHandle(handle === undefined ? view.handle : handle) ?? null,
    source,
    client_id: String(clientId ?? ''),
    command: wirePoint(view.compass.command, 'command'),
    scale: wirePoint(view.compass.vibe, 'vibe'),
    loyalty: wirePoint(view.compass.stack, 'stack'),
    spend_usd: round(clamp(T.est_api_cost_usd, 0, 500000)),
    tokens_m: round(clamp(finite(T.total_tokens) / 1e6, 0, 500000), 2),
    prompts,
    swears: Math.min(count(view.swear_jar?.total_occurrences ?? 0), Math.max(prompts * 5, 50)),
    please_count: Math.min(count(talk?.please_prompts ?? talk?.polite_prompts ?? 0), cap),
    impatient_count: Math.min(count(talk?.impatient_prompts ?? 0), cap),
    night_pct: r1(clamp(view.peak_chaos?.night_owl_pct_22_06 ?? 0, 0, 100)),
    subagents: count(T.subagents_spawned ?? 0),
    models_tried: count(T.models_used ?? view.models?.length ?? 0, 200),
    survival_pct: round(clamp(view.survival_odds?.odds_pct ?? 50, 0, 100)),
    top_provider: normalizeProvider(lead),
  };
}

/** The body as the dialog's inspector shows it: identical, except the private browser key is masked. */
export const CLIENT_ID_MASK = '<private token on this device, stored hashed>';
export function inspectorJson(payload) {
  return JSON.stringify({ ...payload, client_id: CLIENT_ID_MASK }, null, 2);
}

// ───────────────────────────── API responses, cleaned before anything reads them ─────────────────────────────
function cleanPoint(p) {
  if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !POINT_ID.test(p.id)) return null;
  const n = (v, hi = Number.MAX_SAFE_INTEGER) => clamp(v, 0, hi);
  const out = {
    id: String(p.id),
    handle: cleanHandle(p.handle),
    source: MATRIX_SOURCES.includes(p.source) ? p.source : 'cli',
    command: point(p.command),
    scale: point(p.scale),
    loyalty: point(p.loyalty),
    spend_usd: n(p.spend_usd, 1e9),
    tokens_m: n(p.tokens_m, 1e9),
    prompts: n(p.prompts, 1e9),
    swears: n(p.swears, 1e9),
    please_count: n(p.please_count, 1e9),
    impatient_count: n(p.impatient_count, 1e9),
    night_pct: n(p.night_pct, 100),
    subagents: n(p.subagents, 1e9),
    models_tried: n(p.models_tried, 1e6),
    survival_pct: n(p.survival_pct, 100),
    top_provider: PROVIDERS.includes(p.top_provider) ? p.top_provider : 'Other',
  };
  return { ...out, ...rates(out) };
}

/**
 * Clamp and allowlist a GET /api/matrix response. Unknown fields are dropped; only the nine known
 * median keys and the six known leaderboards are read.
 * `leaderboards` is null when the API sent none (the page then ranks the plotted dots itself).
 * `boardPoints` holds the same server rows as cleaned points, for the Leaderboard table.
 */
export function sanitizeMatrix(json) {
  const j = json && typeof json === 'object' && !Array.isArray(json) ? json : {};
  const points = (Array.isArray(j.points) ? j.points.slice(0, MAX_POINTS) : []).map(cleanPoint).filter(Boolean);
  const c = j.counts_by_source && typeof j.counts_by_source === 'object' ? j.counts_by_source : {};
  const counts = { cli: clamp(c.cli, 0, 1e9), export: clamp(c.export, 0, 1e9), memory: clamp(c.memory, 0, 1e9) };
  const m = j.medians && typeof j.medians === 'object' ? j.medians : {};
  const boards = cleanBoards(j.leaderboards);
  const medians = {};
  for (const key of MEDIAN_KEYS) {
    const v = Object.hasOwn(m, key) ? m[key] : undefined;
    if (typeof v === 'number' && Number.isFinite(v)) medians[key] = v;
  }
  return {
    year: Number.isInteger(j.year) ? j.year : MATRIX_YEAR,
    source: ['all', ...MATRIX_SOURCES, 'chat'].includes(j.source) ? j.source : 'all',
    total: Math.max(points.length, clamp(j.total, 0, 1e9)),
    counts_by_source: counts,
    points,
    sampled: j.sampled === true,
    leaderboards: boards?.rows ?? null,
    boardPoints: boards?.points ?? null,
    medians,
  };
}
export const sanitizeMatrixPayload = sanitizeMatrix;

/** Server-computed leaderboards: the top rows per known board, in the server's order, as display rows and as cleaned points. */
function cleanBoards(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rows = {};
  const points = {};
  for (const { key } of BOARDS) {
    const list = Object.hasOwn(raw, key) && Array.isArray(raw[key]) ? raw[key].slice(0, LEADERBOARD_ROWS) : [];
    points[key] = list.map(cleanPoint).filter(Boolean);
    rows[key] = points[key].map((p, i) => boardRow(key, p, i));
  }
  return { rows, points };
}

/**
 * Swear rate and politeness, derived from raw counts exactly as the Worker derives them, so your
 * local preview and every dot are measured the same way.
 */
export function rates(p) {
  const prompts = finite(p?.prompts), swears = finite(p?.swears);
  const please = finite(p?.please_count), impatient = finite(p?.impatient_count);
  return {
    swear_per_100: prompts > 0 ? round((100 * swears) / prompts, 2) : 0,
    politeness_ratio: please + impatient > 0 ? round(please / Math.max(impatient, 1), 3) : null,
  };
}

/** Points that pass the page's source filter: 'all', 'cli' or 'chat' (exports and memory estimates). The API already filters; this keeps the page honest if it did not. */
export function filterPoints(points, filter = 'all') {
  if (filter === 'cli') return points.filter((p) => p.source === 'cli');
  if (filter === 'chat') return points.filter((p) => p.source !== 'cli');
  return points.slice();
}

// ───────────────────────────── where you land ─────────────────────────────
const below = (values, v) => values.filter((x) => x < v).length;
const above = (values, v) => values.filter((x) => x > v).length;
const pctOf = (k, n) => Math.round((100 * k) / n);

/**
 * Live percentiles of `mine` (a submission or point) against the community points.
 * Your own dot (same id) is left out. Fewer than three other dots: no percentiles.
 * @returns {{n: number, enough: boolean, items: {key: string, pct: number, label: string, text: string}[], lines: string[]}}
 */
export function computePercentiles(mine, points, compassKey = 'command', { minN = 3 } = {}) {
  const { app, api } = compassKeys(compassKey);
  const others = (points ?? []).filter((p) => p && (!mine?.id || p.id !== mine.id));
  const n = others.length;
  const empty = { n, enough: false, items: [], lines: [] };
  if (!mine || !mine[api] || n < minN) return empty;
  const words = AXIS_WORDS[app];
  const items = [];
  // one item per axis, told from whichever side is the majority
  const side = (key, values, v, hiWord, loWord) => {
    const lo = below(values, v), hi = above(values, v);
    const [count, word] = lo >= hi ? [lo, hiWord] : [hi, loWord];
    items.push({ key, pct: pctOf(count, values.length), label: `Further toward ${word} than` });
  };
  side('x', others.map((p) => p[api].x), mine[api].x, words.right, words.left);
  side('y', others.map((p) => p[api].y), mine[api].y, words.top, words.bottom);
  const my = { ...rates(mine), spend: finite(mine.spend_usd) };
  const swear = others.map((p) => rates(p).swear_per_100);
  const lo = below(swear, my.swear_per_100), hi = above(swear, my.swear_per_100);
  items.push(lo >= hi ? { key: 'swear', pct: pctOf(lo, n), label: 'Swearier than' } : { key: 'swear', pct: pctOf(hi, n), label: 'Cleaner mouth than' });
  const polite = others.map((p) => rates(p).politeness_ratio).filter((x) => x != null);
  if (my.politeness_ratio != null && polite.length >= minN) {
    const pl = below(polite, my.politeness_ratio), ph = above(polite, my.politeness_ratio);
    items.push(pl >= ph ? { key: 'polite', pct: pctOf(pl, polite.length), label: 'More polite than' } : { key: 'polite', pct: pctOf(ph, polite.length), label: 'Blunter than' });
  }
  const spend = others.map((p) => finite(p.spend_usd)).filter((x) => x > 0);
  if (my.spend > 0 && spend.length >= minN) {
    const sl = below(spend, my.spend), sh = above(spend, my.spend);
    items.push(sl >= sh ? { key: 'spend', pct: pctOf(sl, spend.length), label: 'Bigger compute bill than' } : { key: 'spend', pct: pctOf(sh, spend.length), label: 'Leaner compute bill than' });
  }
  for (const it of items) it.text = `${it.label} ${it.pct}% of plotted devs`;
  return { n, enough: true, items, lines: items.map((it) => it.text) };
}

// ───────────────────────────── leaderboards ─────────────────────────────
/**
 * The boards, in Leaderboard tab order. `label` is the board's name, `tab` the short sort tab and
 * `column` the metric column heading in the table.
 */
export const BOARDS = [
  { key: 'tokens', label: 'Tokens', tab: 'Tokens', column: 'Tokens' },
  { key: 'biggest_whales', label: 'Compute Whales', tab: 'Spend', column: 'Spend' },
  { key: 'sweariest', label: 'Sweariest', tab: 'Swears', column: 'Swears' },
  { key: 'most_polite', label: 'Most Polite', tab: 'Polite', column: 'Please' },
  { key: 'delegation', label: 'Delegation', tab: 'Subagents', column: 'Subagents' },
  { key: 'night_owls', label: '3 AM Owls', tab: '3 AM Owls', column: 'After 10 PM' },
];
const ACTIVE = 20; // the Worker's minimum prompts for the rate boards
const ratio = (r) => (r >= 10 ? Math.round(r) : r1(r));
const BOARD_RULES = {
  tokens: { keep: (p) => p.tokens_m > 0, by: ['tokens_m', 'spend_usd'], metric: (p) => `${tokensM(p.tokens_m)} tokens`, second: (p) => money(p.spend_usd) },
  sweariest:{ keep: (p) => p.prompts >= ACTIVE && p.swears > 0, by: ['swear_per_100', 'swears'], metric: (p) => `${p.swear_per_100} per 100 prompts`, second: (p) => `${int(p.swears)} swears` },
  most_polite: { keep: (p) => p.prompts >= ACTIVE && p.please_count > 0, by: ['politeness_ratio', 'please_count'], metric: (p) => `${ratio(p.politeness_ratio)} : 1 polite`, second: (p) => `${int(p.please_count)} please, ${int(p.impatient_count)} impatient` },
  biggest_whales: { keep: (p) => p.spend_usd > 0, by: ['spend_usd', 'tokens_m'], metric: (p) => money(p.spend_usd), second: (p) => `${tokensM(p.tokens_m)} tokens` },
  night_owls: { keep: (p) => p.prompts >= ACTIVE && p.night_pct > 0, by: ['night_pct', 'prompts'], metric: (p) => `${r1(p.night_pct)}% after 10 PM`, second: (p) => `${int(p.prompts)} prompts` },
  delegation: { keep: (p) => p.subagents > 0, by: ['subagents', 'prompts'], metric: (p) => `${int(p.subagents)} sub-agents`, second: (p) => `${int(p.models_tried)} models tried` },
};
/** Handles caught submitting fake numbers. They are shown last on every board with a Banned badge. */
export const BANNED_HANDLES = Object.freeze(['@thevicpec']);
export const isBanned = (p) => typeof p?.handle === 'string' && BANNED_HANDLES.includes(p.handle.trim().toLowerCase());
/** One display row: rank, who, source tag and two stats as plain text. */
function boardRow(key, p, i) {
  const rule = BOARD_RULES[key];
  return { rank: i + 1, id: p.id, who: p.handle ?? 'Anonymous', source: SOURCE_TAG[p.source], metric: rule.metric(p), secondary: rule.second(p) };
}
/** Every point that qualifies for one board, best first, ties broken by the raw count, then by id. */
function rankPoints(points, key) {
  const rule = BOARD_RULES[key];
  const order = (a, b) => {
    for (const k of rule.by) if (b[k] !== a[k]) return (b[k] ?? 0) - (a[k] ?? 0);
    return a.id.localeCompare(b.id);
  };
  return points.filter(rule.keep).sort(order);
}
/** Top `limit` rows per board, from the (filtered) points. The page prefers the API's own boards, computed over everyone. */
export function computeLeaderboards(points, { limit = 10 } = {}) {
  const out = {};
  for (const { key } of BOARDS) out[key] = rankPoints(points, key).slice(0, limit).map((p, i) => boardRow(key, p, i));
  return out;
}

// ───────────────────────────── the Leaderboard table ─────────────────────────────
/** Rows shown per page of the Leaderboard table. */
export const LEADERBOARD_PAGE = 50;
/** Millions of tokens, one decimal: "168.2B", "573M", "4.2M", "1.1T". */
export function tokensShort(m) {
  const v = finite(m);
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}T`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}B`;
  if (v >= 10) return `${Math.round(v)}M`;
  return `${v.toFixed(1)}M`;
}
/** Whole dollars with separators: "$57,682". */
export const dollars = (n) => `$${int(n)}`;
/** The big number and the quiet line under it, per board. Plain strings: the page puts them in textContent. */
const TABLE_STATS = {
  tokens: { primary: (p) => tokensShort(p.tokens_m), secondary: (p) => (p.spend_usd > 0 ? dollars(p.spend_usd) : `${int(p.prompts)} prompts`) },
  biggest_whales: { primary: (p) => dollars(p.spend_usd), secondary: (p) => `${tokensShort(p.tokens_m)} tokens` },
  sweariest: { primary: (p) => int(p.swears), secondary: (p) => `${p.swear_per_100} per 100` },
  most_polite: { primary: (p) => `${int(p.please_count)} please`, secondary: (p) => `${ratio(p.politeness_ratio ?? 0)} : 1 polite` },
  delegation: { primary: (p) => int(p.subagents), secondary: (p) => `${int(p.prompts)} prompts` },
  night_owls: { primary: (p) => `${r1(p.night_pct)}%`, secondary: (p) => `${int(p.prompts)} prompts` },
};

/** One or two letters for the avatar monogram: "@old_king" is "OK", "@sam" is "SA", nobody is "?". */
export function initialsOf(handle) {
  const name = String(handle ?? '').replace(/^@/, '');
  const parts = name.split(/[_.-]+/).filter(Boolean);
  const letters = parts.length >= 2 ? parts[0][0] + parts[1][0] : name.slice(0, 2);
  return letters.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 2) || '?';
}

const AVATAR_ORIGIN = 'https://unavatar.io/x/';
/**
 * The X avatar for a handle the Matrix accepts, or null when unconfigured or invalid.
 * Loaded only on the Leaderboard and Matrix tabs, lazily, with referrerpolicy="no-referrer".
 */
export function avatarUrl(handle, apiBase = MATRIX_API) {
  const h = matrixHandle(handle);
  if (!h) return null;
  try {
    baseOf(apiBase);
  } catch {
    return null;
  }
  return `${AVATAR_ORIGIN}${encodeURIComponent(h.slice(1).toLowerCase())}?fallback=false`;
}
const X_PROFILE = 'https://x.com/';
/** The X profile for a handle the Matrix accepts, else null (no link is drawn). */
export function xProfileUrl(handle) {
  const h = matrixHandle(handle);
  return h ? `${X_PROFILE}${h.slice(1)}` : null;
}

/**
 * A -10..10 compass value as a mini gauge, in percent of the track: `at` is the dot, and the filled
 * segment runs from the centre (`from`, `width`).
 */
export function gauge(v) {
  const at = r1(((clamp(v, -10, 10) + 10) / 20) * 100);
  return { at, from: Math.min(50, at), width: r1(Math.abs(at - 50)) };
}
const lean = (v, hi, lo) => `${v >= 0 ? hi : lo} ${r1(Math.abs(finite(v)))} of 10`;

const normQuery = (q) => String(q ?? '').trim().replace(/^@+/, '').toLowerCase().slice(0, 31);
function matchesQuery(p, q) {
  if (!q) return true;
  if (p.handle) return p.handle.slice(1).toLowerCase().includes(q);
  return 'anonymous'.startsWith(q);
}

/** One Leaderboard row: every field is plain text or a number; `handle` is set only when it is safe to link. */
function tableRow(key, p, rank) {
  const c = p.command ?? point(null);
  const stats = TABLE_STATS[key];
  return {
    rank,
    id: p.id,
    handle: matrixHandle(p.handle) ?? null,
    who: p.handle ?? 'Anonymous',
    initials: p.handle ? initialsOf(p.handle) : '?',
    archetype: c.archetype || 'Unnamed',
    provider: p.top_provider,
    primary: stats.primary(p),
    secondary: stats.secondary(p),
    boss: c.y,
    micro: c.x,
    bossTitle: `Boss or Polite: ${lean(c.y, 'Boss', 'Polite')}`,
    microTitle: `Vibe or Micro: ${lean(c.x, 'Micromanager', 'Vibe Coder')}`,
    quadrant: (c.y >= 0 ? 0 : 2) + (c.x < 0 ? 0 : 1),
    banned: isBanned(p),
    point: p,
  };
}

/**
 * The Leaderboard table: every plotted dot that qualifies for `board`, ranked by its metric, with
 * the server's own top rows (ranked over everyone, also when the dots are a sample) merged on top.
 * Search filters by handle without changing anyone's rank.
 * @returns {{board: string, ranked: number, total: number, rows: object[]}}
 *   ranked: everyone on the board; total: those matching the search; rows: the first `limit` of them.
 */
export function leaderboardRows({ points = [], boardPoints = null, board = 'tokens', source = 'all', query = '', limit = LEADERBOARD_PAGE } = {}) {
  const key = Object.hasOwn(BOARD_RULES, board) ? board : 'tokens';
  const top = boardPoints && Object.hasOwn(boardPoints, key) && Array.isArray(boardPoints[key]) ? boardPoints[key] : [];
  const seen = new Set();
  const ranked = [];
  for (const p of [...filterPoints(top, source), ...rankPoints(filterPoints(points ?? [], source), key)]) {
    if (!p?.id || seen.has(p.id) || isBanned(p)) continue;
    seen.add(p.id);
    ranked.push(p);
  }
  // banned handles sit below everyone on every board, whatever their numbers
  for (const p of filterPoints(points ?? [], source)) {
    if (p?.id && !seen.has(p.id) && isBanned(p)) { seen.add(p.id); ranked.push(p); }
  }
  const q = normQuery(query);
  const matching = [];
  ranked.forEach((p, i) => { if (matchesQuery(p, q)) matching.push([p, i + 1]); });
  const n = Math.max(0, Math.floor(finite(limit)));
  return { board: key, ranked: ranked.length, total: matching.length, rows: matching.slice(0, n).map(([p, rank]) => tableRow(key, p, rank)) };
}

const quadrantIndex = (c) => ((c?.y ?? 0) >= 0 ? 0 : 2) + ((c?.x ?? 0) < 0 ? 0 : 1);

/**
 * The inspector card for one dot. Plain strings: the page puts them in textContent, and `handle` is
 * set only when the Matrix accepts it (so it is safe to link and to ask for an avatar).
 */
export function describePoint(p, compassKey = 'command') {
  const { api } = compassKeys(compassKey);
  return {
    who: p.handle ?? 'Anonymous',
    handle: matrixHandle(p.handle) ?? null,
    initials: p.handle ? initialsOf(p.handle) : '?',
    quadrant: quadrantIndex(p[api]),
    archetype: p[api]?.archetype || 'Unnamed',
    tokens: finite(p.tokens_m) > 0 ? tokensShort(p.tokens_m) : '0',
    spend: dollars(p.spend_usd),
    swears: int(p.swears),
    subagents: int(p.subagents),
  };
}

// ───────────────────────────── find a handle on the map ─────────────────────────────
/** Rows shown in the Matrix directory before a search narrows it. */
export const FIND_LIMIT = 60;
const byTokens = (a, b) => (b.tokens_m - a.tokens_m) || (b.spend_usd - a.spend_usd) || (b.prompts - a.prompts) || a.id.localeCompare(b.id);

/**
 * The Matrix directory: every plotted dot plus the server's top rows (which may be past the scatter
 * cap), ranked by tokens, then filtered by handle without changing anyone's rank. `exact` is the dot
 * whose handle is exactly the query (ignoring '@' and case), so typing a full handle finds it.
 * @returns {{ranked: number, total: number, exact: object|null, rows: object[]}}
 */
export function findRows({ points = [], boardPoints = null, query = '', compassKey = 'command', limit = FIND_LIMIT } = {}) {
  const { api } = compassKeys(compassKey);
  const extra = boardPoints && typeof boardPoints === 'object' ? BOARDS.flatMap(({ key }) => (Object.hasOwn(boardPoints, key) && Array.isArray(boardPoints[key]) ? boardPoints[key] : [])) : [];
  const seen = new Set();
  const all = [];
  for (const p of [...(points ?? []), ...extra]) {
    if (!p?.id || seen.has(p.id)) continue;
    seen.add(p.id);
    all.push(p);
  }
  all.sort(byTokens);
  const q = normQuery(query);
  const exact = q ? all.find((p) => p.handle && p.handle.slice(1).toLowerCase() === q) ?? null : null;
  const matching = [];
  all.forEach((p, i) => { if (matchesQuery(p, q)) matching.push([p, i + 1]); });
  const n = Math.max(0, Math.floor(finite(limit)));
  const rows = matching.slice(0, n).map(([p, rank]) => ({
    rank,
    id: p.id,
    handle: matrixHandle(p.handle) ?? null,
    who: p.handle ?? 'Anonymous',
    initials: p.handle ? initialsOf(p.handle) : '?',
    quadrant: quadrantIndex(p[api]),
    archetype: p[api]?.archetype || 'Unnamed',
    primary: p.tokens_m > 0 ? tokensShort(p.tokens_m) : `${int(p.prompts)} prompts`,
    secondary: p.spend_usd > 0 ? dollars(p.spend_usd) : '',
    point: p,
  }));
  return { ranked: all.length, total: matching.length, exact, rows };
}

// ───────────────────────────── the plot ─────────────────────────────
const PALETTE = {
  light: { paper: '#F6F4EE', ink: '#182952', muted: '#5A6782', accent: '#B8422B', grid: 'rgba(24,41,82,.10)', q: ['#F2CFC2', '#CEDBF0', '#CFE2D4', '#EFE0AE'], qo: 0.42 },
  dark: { paper: '#18191C', ink: '#F3EFE6', muted: '#96948D', accent: '#DF7862', grid: 'rgba(243,239,230,.07)', q: ['#442E2B', '#2D333F', '#2C3733', '#3B382D'], qo: 0.7 },
};

/** Geometry shared by the SVG and the page's hover lookup. */
export function plotFrame(width = 560, height = 560) {
  const pad = Math.max(16, Math.round(Math.min(width, height) * 0.045));
  const S = Math.max(40, Math.min(width, height) - pad * 2);
  const x0 = r1((width - S) / 2), y0 = r1((height - S) / 2);
  return {
    S, x0, y0, pad,
    px: (x) => r1(x0 + ((clamp(x, -10, 10) + 10) / 20) * S),
    py: (y) => r1(y0 + ((10 - clamp(y, -10, 10)) / 20) * S),
  };
}

/**
 * Paper & Ink scatter of the community on one compass, with your dot and the selected dot on top,
 * each in terracotta with a ring and a name label.
 * @param {{points?: object[], mine?: object|null, selected?: object|null, compassKey?: string, theme?: 'light'|'dark', width?: number, height?: number, medians?: object|null, mineLabel?: string, selectedLabel?: string}} o
 * @returns {string} an <svg> element, every dynamic string escaped
 */
export function renderMatrixSvg({ points = [], mine = null, selected = null, compassKey = 'command', theme = 'light', width = 560, height = 560, medians = null, mineLabel = null, selectedLabel = null } = {}) {
  const { app, api } = compassKeys(compassKey);
  const def = COMPASSES[app];
  const C = PALETTE[theme === 'dark' ? 'dark' : 'light'];
  const { S, x0, y0, px, py } = plotFrame(width, height);
  const half = S / 2, cx = r1(x0 + half), cy = r1(y0 + half);
  const fs = Math.max(8.5, Math.min(11, S / 44));
  const sel = selected?.[api] && selected.id && selected.id !== mine?.id ? selected : null;
  const others = points.filter((p) => p?.[api] && (!mine?.id || p.id !== mine.id) && (!sel || p.id !== sel.id));
  // quadrant tints and a light grid every two compass units
  const quads = [[x0, y0], [cx, y0], [x0, cy], [cx, cy]].map(([qx, qy], i) => `<rect x="${qx}" y="${qy}" width="${r1(half)}" height="${r1(half)}" fill="${C.q[i]}" fill-opacity="${C.qo}"/>`).join('');
  let grid = '';
  for (let i = 1; i < 10; i++) {
    if (i === 5) continue;
    const off = r1((i * S) / 10);
    grid += `M${r1(x0 + off)},${y0}v${S}M${x0},${r1(y0 + off)}h${S}`;
  }
  // medians: from the API when it sent them, else from the dots on screen
  const mx = Number.isFinite(medians?.[`${api}_x`]) ? medians[`${api}_x`] : median(others.map((p) => p[api].x));
  const my = Number.isFinite(medians?.[`${api}_y`]) ? medians[`${api}_y`] : median(others.map((p) => p[api].y));
  const med = others.length >= 3
    ? `<g class="mx-median" stroke="${C.muted}" stroke-width="1" stroke-dasharray="3 4" fill="none"><path d="M${px(mx)},${y0}v${S}M${x0},${py(my)}h${S}"/></g>
<text x="${r1(px(mx) + 4)}" y="${r1(y0 + S - 6)}" font-size="${r1(fs * 0.86)}" font-weight="600" fill="${C.muted}">median</text>`
    : '';
  // corner names: the archetype each quadrant stands for
  const inset = r1(fs * 0.9);
  const corner = (k, x, y, anchor) => `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${fs}" font-weight="650" fill="${C.ink}" fill-opacity=".62" stroke="${C.paper}" stroke-opacity=".85" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${xml(def.quadrants[k])}</text>`;
  const corners = [
    corner('top-left', r1(x0 + inset), r1(y0 + inset + fs * 0.8), 'start'),
    corner('top-right', r1(x0 + S - inset), r1(y0 + inset + fs * 0.8), 'end'),
    corner('bottom-left', r1(x0 + inset), r1(y0 + S - inset), 'start'),
    corner('bottom-right', r1(x0 + S - inset), r1(y0 + S - inset), 'end'),
  ].join('');
  // the community: one solid ink dot per person
  const r = others.length > 600 ? 2.4 : others.length > 150 ? 3 : 3.6;
  const dots = others.map((p) => `<circle cx="${px(p[api].x)}" cy="${py(p[api].y)}" r="${r}" data-point-id="${xml(p.id)}" fill="${C.ink}" fill-opacity=".74"/>`).join('');
  // you and the selected dot, on top of everyone: terracotta, a ring and a name label
  const marker = (p, label, cls) => {
    const mxp = px(p[api].x), myp = py(p[api].y);
    const lfs = r1(fs * 1.18);
    const room = label.length * lfs * 0.62 + 18;
    const right = mxp + room < x0 + S;
    const ly = r1(Math.min(Math.max(myp + lfs * 0.36, y0 + lfs), y0 + S - 4));
    return `<g class="${cls}"${p.id ? ` data-point-id="${xml(p.id)}"` : ''}>
<circle cx="${mxp}" cy="${myp}" r="15" fill="${C.accent}" fill-opacity=".14"/>
<circle cx="${mxp}" cy="${myp}" r="10" fill="none" stroke="${C.accent}" stroke-width="1.5"/>
<circle cx="${mxp}" cy="${myp}" r="5.6" fill="${C.accent}" stroke="${C.paper}" stroke-width="2"/>
<text x="${r1(right ? mxp + 16 : mxp - 16)}" y="${ly}" text-anchor="${right ? 'start' : 'end'}" font-size="${lfs}" font-weight="800" fill="${C.ink}" stroke="${C.paper}" stroke-width="4" stroke-linejoin="round" paint-order="stroke">${xml(label)}</text>
</g>`;
  };
  const mineName = mineLabel ?? mine?.handle ?? 'You';
  const selName = selectedLabel ?? sel?.handle ?? 'Anonymous';
  const you = mine?.[api] ? marker(mine, mineName, 'mx-you') : '';
  const picked = sel ? marker(sel, selName, 'mx-sel') : '';
  const axis = (t, x, y, rot) => `<text x="${x}" y="${y}"${rot ? ` transform="rotate(${rot} ${x} ${y})"` : ''} text-anchor="middle" font-size="${r1(fs * 0.92)}" font-weight="700" letter-spacing=".09em" fill="${C.ink}">${xml(t)}</text>`;
  const gap = r1(fs * 0.7);
  const aria = `${def.title}: ${others.length} community ${others.length === 1 ? 'dot' : 'dots'}${mine?.[api] ? `, yours at ${mine[api].x}, ${mine[api].y}` : ''}${sel ? `, ${selName} at ${sel[api].x}, ${sel[api].y}` : ''}`;
  return `<svg class="mx-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${xml(aria)}" style="font-variant-numeric:tabular-nums">
<rect x="0" y="0" width="${width}" height="${height}" fill="${C.paper}"/>
${quads}
<path d="${grid}" stroke="${C.grid}" stroke-width=".7" fill="none"/>
<path d="M${cx},${y0}v${S}M${x0},${cy}h${S}" stroke="${C.ink}" stroke-width="1.25" fill="none"/>
<rect x="${x0}" y="${y0}" width="${S}" height="${S}" fill="none" stroke="${C.ink}" stroke-width="1.25"/>
${med}
${corners}
<g class="mx-dots">${dots}</g>
${you}
${picked}
${axis(def.labels.top, cx, r1(y0 - gap))}
${axis(def.labels.bottom, cx, r1(y0 + S + gap + fs * 0.7))}
${axis(def.labels.left, r1(x0 - gap), cy, -90)}
${axis(def.labels.right, r1(x0 + S + gap), cy, 90)}
</svg>`;
}

/**
 * A tiny compass glyph for one Leaderboard row: four pastel quadrants, a crosshair and the dot.
 * Accepts a point (its `command` compass, or the one `compassKey` names) or a bare {x, y}.
 * Only clamped numbers reach the markup; the glyph is decorative (the button around it is labelled).
 * @returns {string} an <svg> element
 */
export function renderMiniCompassSvg(pt, theme = 'light', { size = 30, compassKey = 'command' } = {}) {
  const { api } = compassKeys(compassKey);
  const c = pt?.[api] ?? pt ?? {};
  const x = r1(clamp(c.x, -10, 10)), y = r1(clamp(c.y, -10, 10));
  const C = PALETTE[theme === 'dark' ? 'dark' : 'light'];
  const s = Math.round(clamp(size, 16, 96)) || 30;
  const S = s - 2, h = r1(S / 2), mid = r1(1 + S / 2);
  const dx = r1(1 + ((x + 10) / 20) * S), dy = r1(1 + ((10 - y) / 20) * S);
  const quads = [[1, 1], [mid, 1], [1, mid], [mid, mid]].map(([qx, qy], i) => `<rect x="${qx}" y="${qy}" width="${h}" height="${h}" fill="${C.q[i]}"/>`).join('');
  return `<svg class="lb-mini" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}" width="${s}" height="${s}" aria-hidden="true" focusable="false">
${quads}<path d="M${mid},1v${S}M1,${mid}h${S}" stroke="${C.ink}" stroke-opacity=".38" stroke-width=".8" fill="none"/><rect x="1" y="1" width="${S}" height="${S}" fill="none" stroke="${C.ink}" stroke-opacity=".55" stroke-width="1"/><circle cx="${xml(dx)}" cy="${xml(dy)}" r="${r1(s / 10)}" fill="${C.accent}" stroke="${C.paper}" stroke-width="1.2"/>
</svg>`;
}

/** The dot nearest to plot coordinates (in the SVG's own units), within `radius`. */
export function nearestPoint(points, compassKey, x, y, { width = 560, height = 560, radius = 14 } = {}) {
  const { api } = compassKeys(compassKey);
  const { px, py } = plotFrame(width, height);
  let best = null, bestD = radius * radius;
  for (const p of points) {
    if (!p?.[api]) continue;
    const d = (px(p[api].x) - x) ** 2 + (py(p[api].y) - y) ** 2;
    if (d <= bestD) { best = p; bestD = d; }
  }
  return best;
}

// ───────────────────────────── the shareable card ─────────────────────────────
/** Self-contained card styles: the card carries them so the PNG exporter needs nothing else. */
export const MATRIX_CARD_CSS = `
.aw-card.mx-card{width:540px;height:540px;padding:26px 26px 16px}
.aw-card.mx-card h2{font-size:31px}
.mx-card .mx-body{flex:1;min-height:0;display:flex;align-items:center;gap:20px;margin-top:12px}
.mx-card .mx-plot{flex:none;width:330px;height:330px}
.mx-card .mx-plot svg{display:block;width:330px;height:330px}
.mx-card .mx-side{flex:1;min-width:0;display:flex;flex-direction:column;gap:15px}
.mx-card .mx-stat span{display:block;font-size:11.5px;line-height:1.3;font-weight:500;color:var(--muted)}
.mx-card .mx-stat b{display:block;margin-top:2px;font-size:34px;line-height:.92;font-weight:800;font-stretch:96%;letter-spacing:-.03em;font-variant-numeric:lining-nums tabular-nums}
.mx-card .mx-key{display:flex;flex-direction:column;gap:6px;padding-top:12px;border-top:1px solid var(--hair);font-size:11px;font-weight:600}
.mx-card .mx-key i{display:inline-block;width:9px;height:9px;margin-right:7px;border-radius:50%;vertical-align:-1px}
.mx-card .mx-key .k-dot{background:var(--ink);opacity:.78}
.mx-card .mx-key .k-you{background:var(--accent);box-shadow:0 0 0 2px var(--paper),0 0 0 3.4px var(--accent)}
`;

/**
 * A 540 x 540 artboard (1080 x 1080 at the exporter's 2x): the Matrix with your dot, the strongest
 * percentiles and how many real people are plotted.
 */
export function renderMatrixCardHtml({ points = [], mine = null, compassKey = 'command', theme = 'light', total = null, percentiles = null, medians = null, year = MATRIX_YEAR, mineLabel = null } = {}) {
  const { app } = compassKeys(compassKey);
  const def = COMPASSES[app];
  const t = theme === 'dark' ? 'dark' : 'light';
  const count = Number.isFinite(total) ? total : points.length;
  const plotted = `${int(count)} real ${count === 1 ? 'dev' : 'devs'} plotted`;
  const svg = renderMatrixSvg({ points, mine, compassKey: app, theme: t, width: 330, height: 330, medians, mineLabel });
  const stats = (percentiles?.enough ? percentiles.items : [])
    .slice()
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 3)
    .map((it) => `<p class="mx-stat"><span>${xml(it.label)}</span><b>${xml(it.pct)}%</b></p>`);
  if (!stats.length) stats.push(`<p class="mx-stat"><span>Real people on this map</span><b>${xml(int(count))}</b></p>`);
  const key = [
    '<span><i class="k-dot"></i>Community</span>',
    mine ? `<span><i class="k-you"></i>${xml(mineLabel ?? mine.handle ?? 'You')}</span>` : '',
  ].join('');
  const who = mine?.handle ?? 'by @afloresep';
  const label = `${year} Community Matrix, ${def.title}, ${plotted}`;
  return `<article class="aw-card mx-card ${t}" aria-label="${xml(label)}">
<style>${MATRIX_CARD_CSS}</style>
<h2>${xml(year)} Community Matrix</h2>
<p class="sub">${xml(def.title)} · ${xml(plotted)}</p>
<div class="mx-body">
<div class="mx-plot">${svg}</div>
<div class="mx-side">${stats.join('')}<div class="mx-key">${key}</div></div>
</div>
<footer class="sig"><code>${SITE}</code><span>${xml(who)}</span></footer>
</article>`;
}

// ───────────────────────────── network (opt-in only) ─────────────────────────────
export class MatrixError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'MatrixError';
    this.code = code;
  }
}
export const isMatrixConfigured = (apiBase = MATRIX_API) => !!String(apiBase ?? '').trim();

function baseOf(apiBase) {
  const b = String(apiBase ?? '').trim().replace(/\/+$/, '');
  if (!b) throw new MatrixError('The Community Matrix is not open yet. Nothing was sent.', 'unconfigured');
  if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?$|^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(b)) throw new MatrixError('The Matrix address is not a plain https origin.', 'bad-base');
  return b;
}

const ERRORS = {
  rate_limited: 'Too many tries from this network. Wait a few minutes and try again.',
  invalid_submission: 'The Matrix refused these numbers. Rebuild your cards with the latest llm-wrapped and try again.',
  origin_not_allowed: 'The Matrix only accepts dots from the official page.',
  storage_unavailable: 'The Matrix is resting. Try again in a minute.',
  server_misconfigured: 'The Matrix is resting. Try again in a minute.',
  invalid_client_id: 'This browser key was refused. Clear site data and try again.',
};

const tooLarge = () => new MatrixError('The Matrix answered with more data than expected, so none of it was used.', 'too-large');
/**
 * Read a response as JSON without ever holding more than `maxBytes` of it: the declared length is
 * checked first, then real bytes are counted off the stream. Throws MatrixError('too-large') past
 * the budget, or a SyntaxError when the bytes are not JSON.
 */
export async function readJsonLimited(res, maxBytes) {
  const declared = Number(res?.headers?.get?.('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel?.().catch?.(() => {});
    throw tooLarge();
  }
  let bytes;
  const stream = res?.body;
  if (stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(value);
    }
    bytes = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.byteLength;
    }
  } else if (typeof res?.text === 'function') {
    bytes = new TextEncoder().encode(await res.text());
    if (bytes.byteLength > maxBytes) throw tooLarge();
  } else {
    throw new SyntaxError('no body');
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function call(f, url, init = {}, maxBytes = SMALL_MAX_BYTES) {
  if (typeof f !== 'function') throw new MatrixError('This browser cannot reach the Matrix.', 'no-fetch');
  let res;
  try {
    res = await f(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', ...init });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new MatrixError('The Matrix could not be reached. Check your connection and try again.', 'network');
  }
  let body = null;
  try {
    body = await readJsonLimited(res, res.ok ? maxBytes : Math.min(maxBytes, SMALL_MAX_BYTES));
  } catch (e) {
    if (e?.code === 'too-large') throw e;
    if (e?.name === 'AbortError') throw e;
    /* not JSON */
  }
  if (body !== null && (typeof body !== 'object' || Array.isArray(body))) body = null;
  if (!res.ok || !body) {
    const code = str(body?.error, 64);
    throw new MatrixError(ERRORS[code] ?? `The Matrix answered ${res.status}. Try again in a minute.`, code || 'http');
  }
  return body;
}

/** GET the community points. Pass `fetch` and `apiBase` to test without a network. */
export async function fetchMatrix({ apiBase = MATRIX_API, year = MATRIX_YEAR, source = 'all', fetch: f = globalThis.fetch, signal } = {}) {
  const q = new URLSearchParams({ year: String(year), source: ['all', 'chat', ...MATRIX_SOURCES].includes(source) ? source : 'all' });
  return sanitizeMatrix(await call(f, `${baseOf(apiBase)}/api/matrix?${q}`, { method: 'GET', signal }, MATRIX_MAX_BYTES));
}

/** POST one submission (buildSubmission output). Returns { ok, id, updated }. */
export async function submitMatrix({ apiBase = MATRIX_API, payload, fetch: f = globalThis.fetch, signal } = {}) {
  if (!payload || !HEX32.test(payload.client_id)) throw new MatrixError('Missing browser id.', 'bad-payload');
  const body = await call(f, `${baseOf(apiBase)}/api/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal });
  if (!POINT_ID.test(String(body.id ?? ''))) throw new MatrixError('The Matrix did not confirm your dot.', 'http');
  return { ok: true, id: String(body.id), updated: body.updated === true };
}

/** DELETE this browser's dot. Returns { ok, deleted }: `deleted` is true only when the API says exactly `true`. */
export async function deleteMatrix({ apiBase = MATRIX_API, clientId, fetch: f = globalThis.fetch, signal } = {}) {
  if (!HEX32.test(String(clientId ?? ''))) throw new MatrixError('Missing browser id.', 'bad-payload');
  const body = await call(f, `${baseOf(apiBase)}/api/submit`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: clientId }), signal });
  return { ok: body.ok === true, deleted: body.deleted === true };
}
export const removeFromMatrix = deleteMatrix;
