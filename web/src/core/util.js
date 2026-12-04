// Small shared helpers: local-time bucketing, model naming, provider folding.

const pad = (n) => String(n).padStart(2, '0');

/** Local calendar day (YYYY-MM-DD) of an epoch-ms timestamp, in the machine's timezone. */
export function localDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** UTC calendar day (YYYY-MM-DD) of an epoch-ms timestamp. */
export function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function localHour(ms) {
  return new Date(ms).getHours();
}

/** Monday = 0 ... Sunday = 6. */
export function localWeekday(ms) {
  return (new Date(ms).getDay() + 6) % 7;
}

export function parseIso(s) {
  if (typeof s !== 'string' || !s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function dayDiff(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/** Reporting window for a calendar year in local time, capped at `until` (default: now). */
export function makePeriod(year, until = Date.now()) {
  const startMs = new Date(year, 0, 1).getTime();
  const yearEnd = new Date(year + 1, 0, 1).getTime() - 1;
  const endMs = Math.min(yearEnd, until);
  return {
    year,
    startMs,
    endMs,
    startDay: `${year}-01-01`,
    endDay: localDay(endMs),
    has: (ms) => ms != null && ms >= startMs && ms <= endMs,
    hasDay: (day) => typeof day === 'string' && day.startsWith(`${year}-`) && day <= localDay(endMs),
  };
}

/** "anthropic/claude-opus-4-5-20251101" -> "claude-opus-4-5". */
export function normModel(m) {
  if (!m) return 'unknown';
  const bare = String(m).split('/').pop();
  return bare.replace(/-20\d{6}$/, '');
}

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** claude-opus-5-5 -> Claude Opus 5.5, gpt-6-astra -> GPT-6 Astra, gemini-4-neon -> Gemini 4 Neon. */
export function prettyModel(m) {
  if (m.startsWith('claude-')) {
    const [fam, ...ver] = m.slice(7).split('-');
    return `Claude ${cap(fam)} ${ver.join('.')}`.trim();
  }
  if (m.startsWith('gpt-')) {
    const [ver, ...rest] = m.slice(4).split('-');
    return `GPT-${ver} ${rest.map(cap).join(' ')}`.trim();
  }
  if (m.startsWith('gemini-')) return m.split('-').map(cap).join(' ');
  if (m.startsWith('grok-')) {
    return `Grok ${m
      .slice(5)
      .split('-')
      .map((part) => (/^\d/.test(part) ? part : cap(part)))
      .join(' ')}`.trim();
  }
  return m;
}

/** Shorter display name for tight spaces: "Claude Opus 4.7" -> "Opus 4.7". */
export function shortModel(m) {
  return prettyModel(m).replace(/^Claude /, '');
}

export const PROVIDER_LABEL = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  gemini: 'Gemini',
  grok: 'Grok',
  pi: 'Pi',
  cursor: 'Cursor',
  other: 'Other',
};
export const PROVIDER_ORDER = ['claude', 'codex', 'antigravity', 'opencode', 'gemini', 'grok', 'pi', 'cursor', 'other'];

/**
 * Fold any provider instance / account / profile key into a merged vendor key.
 * Instance keys can embed profile names ("claudeAgent_<profile>"): only the vendor survives.
 */
export function foldProvider(key) {
  const k = String(key ?? '').toLowerCase();
  if (k.includes('claude') || k.includes('anthropic')) return 'claude';
  if (k.includes('codex') || k.includes('openai')) return 'codex';
  if (k.includes('antigravity')) return 'antigravity';
  if (k.includes('opencode')) return 'opencode';
  if (k.includes('gemini')) return 'gemini';
  if (k.includes('grok') || k.includes('xai')) return 'grok';
  if (k === 'pi' || k.includes('pi-coding')) return 'pi';
  if (k.includes('cursor')) return 'cursor';
  return 'other';
}

export const sum = (arr) => arr.reduce((a, b) => a + b, 0);
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const round = (x, digits = 0) => {
  const f = 10 ** digits;
  return Math.round((x + Number.EPSILON) * f) / f;
};

export function bump(map, key, n = 1) {
  map.set(key, (map.get(key) ?? 0) + n);
}

export function tokDict(inp, cr, cw, out) {
  const input = Math.round(inp);
  const cache_read = Math.round(cr);
  const cache_create = Math.round(cw);
  const output = Math.round(out);
  return {
    input,
    cache_read,
    cache_create,
    output,
    total: input + cache_read + cache_create + output,
    non_cached_input_plus_output: input + output,
  };
}

export function humanTokens(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

export function longestStreak(days) {
  const ds = [...days].sort();
  if (!ds.length) return { days: 0, start: null, end: null };
  let best = 1;
  let cur = 1;
  let bestEnd = ds[0];
  for (let i = 1; i < ds.length; i++) {
    cur = dayDiff(ds[i - 1], ds[i]) === 1 ? cur + 1 : 1;
    if (cur > best) {
      best = cur;
      bestEnd = ds[i];
    }
  }
  return { days: best, start: addDays(bestEnd, -(best - 1)), end: bestEnd };
}

/** Hours covered by consecutive events less than `gapS` seconds apart. */
export function activeHours(tsList, gapS = 600) {
  const ts = Float64Array.from(tsList).sort();
  let total = 0;
  for (let i = 1; i < ts.length; i++) {
    const g = (ts[i] - ts[i - 1]) / 1000;
    if (g <= gapS) total += g;
  }
  return total / 3600;
}
