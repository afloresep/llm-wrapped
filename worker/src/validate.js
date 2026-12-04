// Pure validation + aggregation for the Community Matrix. Zero dependencies, no Worker globals:
// importable from the Worker and from Node tests alike.

/**
 * Quadrant -> archetype, copied verbatim from `quadrants` in src/compass.mjs.
 * Wire names map to compass keys as: command -> `command`, scale -> `vibe`, loyalty -> `stack`.
 */
export const ARCHETYPE_QUADRANTS = Object.freeze({
  command: Object.freeze({ 'top-left': 'Hands-Off Boss', 'top-right': 'Backseat Driver', 'bottom-left': 'Chill Delegator', 'bottom-right': 'Anxious Senior' }),
  scale: Object.freeze({ 'top-left': 'Compute Goblin', 'top-right': 'MRR Demon', 'bottom-left': 'Healthy Academic', 'bottom-right': 'Weekend Indie' }),
  loyalty: Object.freeze({ 'top-left': 'SOTA Chaser', 'top-right': 'Hype Shipper', 'bottom-left': 'Purist', 'bottom-right': 'One-Stack Indie' }),
});
/** Archetype allowlists (top-left, top-right, bottom-left, bottom-right). */
export const ALLOWED_ARCHETYPES = Object.freeze(
  Object.fromEntries(Object.entries(ARCHETYPE_QUADRANTS).map(([k, q]) => [k, Object.freeze(Object.values(q))])),
);
/** Same rule as quadrantOf() in src/compass.mjs: a score of exactly 0 falls on the right / top side. */
export const quadrantOf = (x, y) => `${y >= 0 ? 'top' : 'bottom'}-${x < 0 ? 'left' : 'right'}`;
/** The archetype a stored (x, y) stands for. The server never trusts a client-sent name. */
export const archetypeFor = (compass, x, y) => ARCHETYPE_QUADRANTS[compass][quadrantOf(x, y)];

export const COMPASS_FIELDS = Object.freeze(['command', 'scale', 'loyalty']);
export const ALLOWED_PROVIDERS = Object.freeze(['Claude', 'Codex', 'Antigravity', 'OpenCode', 'Gemini', 'Grok', 'Pi', 'ChatGPT', 'Other']);
export const ALLOWED_SOURCES = Object.freeze(['cli', 'export', 'memory']);
/** GET /api/matrix filters: every stored source, `all`, and `chat` (= export + memory). */
export const MATRIX_SOURCE_FILTERS = Object.freeze(['all', 'cli', 'export', 'memory', 'chat']);

/** The only keys a POST body, a compass object and a DELETE body may carry. */
export const SUBMISSION_KEYS = Object.freeze([
  'year', 'handle', 'source', 'client_id', 'command', 'scale', 'loyalty',
  'spend_usd', 'tokens_m', 'prompts', 'swears', 'please_count', 'impatient_count',
  'night_pct', 'subagents', 'models_tried', 'survival_pct', 'top_provider',
]);
export const COMPASS_KEYS = Object.freeze(['x', 'y', 'archetype']);
export const DELETE_KEYS = Object.freeze(['client_id']);

export const HANDLE_RE = /^[a-zA-Z0-9_]{1,30}$/;
export const CLIENT_ID_RE = /^[a-zA-Z0-9_-]{16,64}$/;
export const MAX_POINTS = 2500;
export const LEADERBOARD_SIZE = 10;
export const LEADERBOARD_MIN_PROMPTS = 20;

const RESERVED_HANDLES = new Set([
  'admin', 'administrator', 'root', 'system', 'moderator', 'mod', 'support', 'staff',
  'null', 'undefined', 'anonymous', 'anon', 'llmwrapped', 'llm_wrapped',
]);

export const round2 = (x) => Math.round(x * 100) / 100;
export const round3 = (x) => Math.round(x * 1000) / 1000;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
/** Keys of `obj` outside `allowed` (own enumerable keys only). */
const unknownKeys = (obj, allowed) => Object.keys(obj).filter((k) => !allowed.includes(k));

/** Normalizes an optional handle: returns `@name`, null, or undefined when invalid. */
export function normalizeHandle(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') return undefined;
  if (raw.length > 31) return undefined; // '@' + 30
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '@') return null;
  const name = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
  if (!HANDLE_RE.test(name)) return undefined;
  if (RESERVED_HANDLES.has(name.toLowerCase())) return undefined;
  return `@${name}`;
}

export function isValidClientId(v) {
  return typeof v === 'string' && CLIENT_ID_RE.test(v);
}

/**
 * Validates an untrusted DELETE body: exactly `{ client_id }`, nothing else.
 * @returns {{ ok: true, client_id: string } | { ok: false }}
 */
export function validateDeleteBody(raw) {
  if (!isPlainObject(raw) || unknownKeys(raw, DELETE_KEYS).length || !isValidClientId(raw.client_id)) return { ok: false };
  return { ok: true, client_id: raw.client_id };
}

/**
 * Validates an untrusted submission body.
 * @returns {{ ok: true, value: object } | { ok: false, errors: string[] }}
 *   `value` holds exactly the columns to store (plus `client_id`, which the caller hashes).
 */
export function validateSubmission(raw) {
  if (!isPlainObject(raw)) return { ok: false, errors: ['body must be a JSON object'] };
  const errors = [];
  const out = {};

  const extra = unknownKeys(raw, SUBMISSION_KEYS);
  if (extra.length) errors.push(`unknown field(s): ${extra.slice(0, 5).map((k) => k.slice(0, 32)).join(', ')}`);

  // year
  if (!Number.isInteger(raw.year) || raw.year < 2024 || raw.year > 2100) errors.push('year must be an integer between 2024 and 2100');
  else out.year = raw.year;

  // handle
  const handle = normalizeHandle(raw.handle);
  if (handle === undefined) errors.push('handle must be 1-30 letters, digits or underscores (optionally prefixed with @)');
  else out.handle = handle;

  // source
  if (typeof raw.source !== 'string' || !ALLOWED_SOURCES.includes(raw.source)) errors.push(`source must be one of ${ALLOWED_SOURCES.join(', ')}`);
  else out.source = raw.source;

  // client_id
  if (!isValidClientId(raw.client_id)) errors.push('client_id must be 16-64 characters of [a-zA-Z0-9_-]');
  else out.client_id = raw.client_id;

  // compasses
  for (const key of COMPASS_FIELDS) {
    const c = raw[key];
    if (!isPlainObject(c)) {
      errors.push(`${key} must be an object with x and y (and optionally archetype)`);
      continue;
    }
    let bad = false;
    if (unknownKeys(c, COMPASS_KEYS).length) {
      errors.push(`${key} may only contain x, y and archetype`);
      bad = true;
    }
    for (const axis of ['x', 'y']) {
      if (!isNum(c[axis]) || c[axis] < -10 || c[axis] > 10) {
        errors.push(`${key}.${axis} must be a finite number between -10 and 10`);
        bad = true;
      }
    }
    // `archetype` is optional (older clients send it). When present it must be a known name for
    // this compass, but the stored name is always derived from the stored (x, y), so the two can
    // never disagree.
    if (c.archetype !== undefined && (typeof c.archetype !== 'string' || !ALLOWED_ARCHETYPES[key].includes(c.archetype))) {
      errors.push(`${key}.archetype is not a known ${key} archetype`);
      bad = true;
    }
    if (!bad) {
      const x = round2(c.x) || 0; // `|| 0` folds -0 into 0
      const y = round2(c.y) || 0;
      out[`${key}_x`] = x;
      out[`${key}_y`] = y;
      out[`${key}_archetype`] = archetypeFor(key, x, y);
    }
  }

  // numeric stats
  const real = (name, min, max, round = round2) => {
    const v = raw[name];
    if (!isNum(v) || v < min || v > max) {
      errors.push(`${name} must be a number between ${min} and ${max}`);
      return undefined;
    }
    return (out[name] = round(v));
  };
  const int = (name, min, max) => {
    const v = raw[name];
    if (!Number.isInteger(v) || v < min || v > max) {
      errors.push(`${name} must be an integer between ${min} and ${max}`);
      return undefined;
    }
    return (out[name] = v);
  };

  real('spend_usd', 0, 500000);
  const tokens = real('tokens_m', 0, 500000, round3);
  const prompts = int('prompts', 0, 2000000);
  if (prompts !== undefined && tokens !== undefined && prompts < 1 && !(tokens > 0)) {
    errors.push('submission is empty: prompts must be >= 1 or tokens_m > 0');
  }
  const swears = int('swears', 0, 500000);
  const please = int('please_count', 0, 500000);
  const impatient = int('impatient_count', 0, 500000);
  real('night_pct', 0, 100);
  int('subagents', 0, 500000);
  int('models_tried', 0, 200);
  real('survival_pct', 0, 100);

  if (prompts !== undefined) {
    if (swears !== undefined && swears > Math.max(prompts * 5, 50)) errors.push('swears is implausibly high for the number of prompts');
    if (please !== undefined && please > Math.max(prompts * 2, 50)) errors.push('please_count is implausibly high for the number of prompts');
    if (impatient !== undefined && impatient > Math.max(prompts * 2, 50)) errors.push('impatient_count is implausibly high for the number of prompts');
  }

  if (typeof raw.top_provider !== 'string' || !ALLOWED_PROVIDERS.includes(raw.top_provider)) errors.push(`top_provider must be one of ${ALLOWED_PROVIDERS.join(', ')}`);
  else out.top_provider = raw.top_provider;

  if (errors.length) return { ok: false, errors };

  // Derived server-side; client-supplied values for these are ignored.
  out.swear_per_100 = out.prompts > 0 ? round2((out.swears / out.prompts) * 100) : 0;
  out.politeness_ratio = round3(out.please_count / Math.max(out.impatient_count, 1));
  return { ok: true, value: out };
}

// ----------------------------------------------------------------------------- read side

/** Public projection of a DB row. Only allowlisted columns, so client_hash can never leak. */
export function toPublicPoint(row) {
  return {
    id: row.id,
    handle: row.handle ?? null,
    source: row.source,
    command: { x: row.command_x, y: row.command_y, archetype: row.command_archetype },
    scale: { x: row.scale_x, y: row.scale_y, archetype: row.scale_archetype },
    loyalty: { x: row.loyalty_x, y: row.loyalty_y, archetype: row.loyalty_archetype },
    spend_usd: row.spend_usd,
    tokens_m: row.tokens_m,
    prompts: row.prompts,
    swears: row.swears,
    swear_per_100: row.swear_per_100,
    please_count: row.please_count,
    impatient_count: row.impatient_count,
    politeness_ratio: row.politeness_ratio,
    night_pct: row.night_pct,
    subagents: row.subagents,
    models_tried: row.models_tried,
    survival_pct: row.survival_pct,
    top_provider: row.top_provider,
    updated_at: row.updated_at,
  };
}

export function median(values) {
  const v = values.filter(isNum).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

const MEDIAN_FIELDS = [
  ['command_x', round2], ['command_y', round2],
  ['scale_x', round2], ['scale_y', round2],
  ['loyalty_x', round2], ['loyalty_y', round2],
  ['spend_usd', round2], ['swear_per_100', round2], ['politeness_ratio', round3],
];

/**
 * Leaderboard definitions. Each one becomes a single `ORDER BY ... LIMIT 10` query over the whole
 * population for the year and source (never over the 2,500 plotted dots), so older winners stay
 * on the boards. `where` is fixed SQL text; no request data is ever spliced into it.
 */
export const LEADERBOARDS = Object.freeze({
  sweariest: { where: `prompts >= ${LEADERBOARD_MIN_PROMPTS} AND swears > 0`, order: 'swear_per_100 DESC, swears DESC' },
  most_polite: { where: `prompts >= ${LEADERBOARD_MIN_PROMPTS} AND please_count > 0`, order: 'politeness_ratio DESC, please_count DESC' },
  biggest_whales: { where: 'spend_usd > 0', order: 'spend_usd DESC, tokens_m DESC' },
  night_owls: { where: `prompts >= ${LEADERBOARD_MIN_PROMPTS} AND night_pct > 0`, order: 'night_pct DESC, prompts DESC' },
  delegation: { where: 'subagents > 0', order: 'subagents DESC, prompts DESC' },
  tokens: { where: 'tokens_m > 0', order: 'tokens_m DESC, spend_usd DESC' },
});

/** Total rows for a source filter, from `SELECT source, COUNT(*) AS n ... GROUP BY source`. */
export function countsFromRows(countRows) {
  const counts_by_source = { cli: 0, export: 0, memory: 0 };
  for (const r of Array.isArray(countRows) ? countRows : []) {
    if (r && Object.hasOwn(counts_by_source, r.source)) counts_by_source[r.source] = Math.max(0, Number(r.n) || 0);
  }
  return counts_by_source;
}

export function totalFor(counts, source) {
  if (source === 'all') return counts.cli + counts.export + counts.memory;
  if (source === 'chat') return counts.export + counts.memory;
  return counts[source] ?? 0;
}

/**
 * Builds the GET /api/matrix payload from the bounded query results.
 * @param {{ year: number, source: string, countRows?: object[], pointRows?: object[], boardRows?: Record<string, object[]> }} input
 *   countRows: per-source counts for the year; pointRows: the latest <= MAX_POINTS rows for the
 *   source filter, newest first; boardRows: each leaderboard's top rows, already ordered by SQL.
 */
export function computeMatrixResponse({ year, source = 'all', countRows = [], pointRows = [], boardRows = {} } = {}) {
  const counts_by_source = countsFromRows(countRows);
  const total = totalFor(counts_by_source, source);
  const sample = (Array.isArray(pointRows) ? pointRows : []).slice(0, MAX_POINTS);

  const medians = {};
  for (const [field, round] of MEDIAN_FIELDS) {
    const m = median(sample.map((r) => r[field]));
    medians[field] = m === null ? null : round(m);
  }

  const leaderboards = {};
  for (const key of Object.keys(LEADERBOARDS)) {
    const rows = Array.isArray(boardRows[key]) ? boardRows[key] : [];
    leaderboards[key] = rows.slice(0, LEADERBOARD_SIZE).map((row, i) => ({ rank: i + 1, ...toPublicPoint(row) }));
  }

  return {
    year,
    source,
    total: Math.max(total, sample.length),
    counts_by_source,
    points: sample.map(toPublicPoint),
    // true when medians (and the client's percentiles) come from the latest MAX_POINTS dots only
    sampled: sample.length < total,
    leaderboards,
    medians,
  };
}
