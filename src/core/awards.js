// GENERATED from src/awards.mjs by scripts/sync-web.mjs. Do not edit: change the source and re-run.
// The awards card: four awards out of a pool of twenty, picked by how far past the bar each one is.
// Pure ESM, browser and Node. Reads the full CLI payload, a chat-export payload, or the unpacked
// share view. Every line of text is built from counts and fixed strings, never from prompt text.
import { computeRhythmFromPayload } from './rhythm.js';

export const AWARDS_SHOWN = 4;

const r1 = (x) => Math.round(x * 10) / 10;
const clamp = (x) => (x > 1 ? 1 : x > 0 ? x : 0);
/** A finite number, else 0. */
const num = (v) => {
  const n = typeof v === 'number' ? v : v == null || v === '' ? NaN : Number(v);
  return Number.isFinite(n) ? n : 0;
};
/** First argument that is a finite number above zero, else 0. */
const firstPositive = (...values) => {
  for (const v of values) if (num(v) > 0) return num(v);
  return 0;
};
const int = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const pctText = (x) => String(r1(x));
const times = (n) => (Math.round(n) === 1 ? 'once' : `${int(n)} times`);
const plural = (n, word) => `${int(n)} ${word}${Math.round(n) === 1 ? '' : 's'}`;
function tokensText(n) {
  if (n >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return int(n);
}

/** 0 at the bar, 1 at the value that counts as extreme: linear, and logarithmic for open-ended counts. */
const lin = (v, bar, extreme) => clamp((v - bar) / (extreme - bar));
const log = (v, bar, extreme) => (v > 0 ? clamp(Math.log(v / bar) / Math.log(extreme / bar)) : 0);
/** How close a value is to its bar, for the fallback ranking. null = nothing recorded. */
const toward = (v, bar) => (v > 0 ? clamp(v / bar) : null);

const LANGUAGES = {
  en: ['EN', 'English'],
  es: ['ES', 'Spanish'],
  fr: ['FR', 'French'],
  de: ['DE', 'German'],
  pt: ['PT', 'Portuguese'],
  it: ['IT', 'Italian'],
  ca: ['CA', 'Catalan'],
};
const MIN_PROMPTS_PER_LANGUAGE = 3;

/** Prompts and swears per language -> the loud one and the restrained one, or null. */
function bilingualPair(p) {
  const prompts = {};
  const lang = p.prompt_audit?.language;
  if (lang && (lang.english != null || lang.spanish != null)) {
    const mixed = num(lang.mixed_en_es);
    prompts.en = num(lang.english) + mixed;
    prompts.es = num(lang.spanish) + mixed;
    for (const [k, v] of Object.entries(lang.other ?? {})) prompts[k] = num(v);
  } else if (p.talk) {
    prompts.es = num(p.talk.spanish_prompts);
    prompts.en = Math.max(num(p.talk.prompts_audited) - prompts.es, 0);
  }
  const swears = {};
  const byLanguage = p.prompt_audit?.swears?.total_by_language;
  if (byLanguage) for (const [k, v] of Object.entries(byLanguage)) swears[k] = num(v);
  else for (const row of p.swear_jar?.by_lang ?? []) swears[row.lang] = num(row.count);

  const used = Object.keys(prompts)
    .filter((k) => LANGUAGES[k] && prompts[k] >= MIN_PROMPTS_PER_LANGUAGE)
    .map((k) => ({ lang: k, code: LANGUAGES[k][0], name: LANGUAGES[k][1], prompts: prompts[k], swears: swears[k] ?? 0 }));
  if (used.length < 2) return null;
  const loud = used.reduce((a, b) => (b.swears > a.swears ? b : a));
  const quiet = used.filter((l) => l !== loud).reduce((a, b) => (b.swears < a.swears || (b.swears === a.swears && b.prompts > a.prompts) ? b : a));
  if (quiet.swears > 2 || loud.swears <= 2 || loud.swears <= quiet.swears) return null;
  // swears the quiet language would hold at the loud language's rate: the restraint on show
  const expected = (quiet.prompts * loud.swears) / Math.max(loud.prompts, 1);
  return { loud, quiet, expected };
}

/** Every number the awards read, from any payload shape. Missing values are 0. */
function readMetrics(p, rhythm) {
  const head = p.headline ?? p.totals ?? {};
  const rf = p.reflexes ?? {};
  const sj = p.swear_jar ?? {};
  const pk = p.peak_chaos ?? {};
  const cmd = p.compass?.command?.y?.metrics ?? {};
  const swearRate = firstPositive(sj.swear_rate_pct, p.prompt_audit?.swears?.swear_rate_pct, cmd.swear_rate_pct, p.compass?.metrics?.swear_rate_pct);
  return {
    subagents: num(head.subagents_spawned),
    command: rf.top_command?.phrase ? String(rf.top_command.phrase) : null,
    commandCount: num(rf.top_command?.count),
    cache: num(head.cache_hit_rate_pct),
    pair: bilingualPair(p),
    // a one-hour "histogram" (an estimate from chat memory) says nothing about the share of nights
    night: rhythm.low_sample ? num(pk.night_owl_pct_00_05) : num(rhythm.night_pct),
    apologies: num(rf.apologies_count),
    rollbacks: num(rf.rollback_count),
    topModelShare: num((p.top_models ?? p.models)?.[0]?.share_pct),
    models: num(head.models_used),
    median: firstPositive(rf.median_chars, p.prompts?.median_prompt_chars, p.compass?.command?.x?.metrics?.median_prompt_chars, p.compass?.metrics?.median_prompt_chars),
    longest: num(rf.max_chars),
    shortPct: num(rf.short_prompts_pct),
    swearRate,
    swears: num(sj.total_occurrences),
    swearEvery: firstPositive(sj.one_every_n_prompts) || (swearRate ? Math.max(1, Math.round(100 / swearRate)) : 0),
    polite: firstPositive(p.prompt_audit?.politeness?.prompts_with_please_or_thanks, p.talk?.polite_prompts, cmd.polite_prompts),
    impatient: firstPositive(p.prompt_audit?.frustration?.prompts_with_why_fix_or_still, p.talk?.impatient_prompts, cmd.impatient_prompts),
    weekend: num(rhythm.weekend_pct),
    weekendUnit: rhythm.unit === 'active_days' ? 'active days' : 'prompts',
    turns: firstPositive(pk.longest_session?.messages, p.compass?.vibe?.y?.metrics?.longest_session_turns),
    streak: firstPositive(head.longest_streak_days, pk.longest_streak?.days),
    yells: num(rf.all_caps_yells),
    panic: num(rf.panic_punctuation),
    retries: num(rf.retry_loop_count),
    tokens: firstPositive(head.total_tokens_exact, head.total_tokens),
    activeDays: num(head.active_days),
    daysInPeriod: num(head.days_in_period),
  };
}

const marathonDetail = (m) => [m.streak > 0 ? `${int(m.streak)}-day streak` : null, m.turns > 0 ? `${int(m.turns)}-turn session` : null].filter(Boolean).join(' · ') || null;

/**
 * The pool. Per award:
 *   earned(m)      the bar
 *   detail(m)      the line under the title (null = cannot be said for this payload)
 *   heat(m)        0 at the bar, 1 at an extreme value: ranks the earned awards
 *   near(m)        0..1, how close an unearned award is (null = no data): ranks the fallbacks
 *   nearDetail(m)  the line for a fallback, when the earned line would not be true
 *   pad(m)         a line that holds with nothing recorded at all, or null
 */
const POOL = [
  {
    id: 'delegation_overlord',
    title: 'Delegation Overlord',
    icon: 'crown',
    earned: (m) => m.subagents >= 50,
    detail: (m) => `${plural(m.subagents, 'subagent')} spawned`,
    heat: (m) => log(m.subagents, 50, 1000),
    near: (m) => toward(m.subagents, 50),
  },
  {
    id: 'echo_chamber',
    title: 'Echo Chamber',
    icon: 'repeat',
    earned: (m) => m.commandCount >= 25,
    detail: (m) => `Typed "${m.command ?? 'the same thing'}" ${times(m.commandCount)}`,
    heat: (m) => log(m.commandCount, 25, 200),
    near: (m) => toward(m.commandCount, 25),
  },
  {
    id: 'cache_whisperer',
    title: 'Cache Whisperer',
    icon: 'layers',
    earned: (m) => m.cache >= 85,
    detail: (m) => `${pctText(m.cache)}% cache hit rate`,
    // hit rates bunch up in the 90s for anyone with prompt caching on: only the top of the range stands out
    heat: (m) => lin(m.cache, 85, 99.5) ** 2,
    near: (m) => toward(m.cache, 85),
  },
  {
    id: 'bilingual_restraint',
    title: 'Bilingual Restraint',
    icon: 'globe',
    earned: (m) => !!m.pair,
    detail: (m) => (m.pair ? `${int(m.pair.loud.swears)} ${m.pair.loud.code} swears, ${int(m.pair.quiet.swears)} in ${m.pair.quiet.name}` : null),
    heat: (m) => clamp((m.pair.expected - m.pair.quiet.swears) / 10),
    near: () => null,
  },
  {
    id: 'three_am_regular',
    title: '3 AM Regular',
    icon: 'moon',
    earned: (m) => m.night >= 18,
    detail: (m) => `${pctText(m.night)}% of prompts after midnight`,
    heat: (m) => lin(m.night, 18, 50),
    near: (m) => toward(m.night, 18),
  },
  {
    id: 'serial_apologizer',
    title: 'Serial Apologizer',
    icon: 'handshake',
    earned: (m) => m.apologies >= 15,
    detail: (m) => `Said sorry to an LLM ${times(m.apologies)}`,
    heat: (m) => log(m.apologies, 15, 150),
    near: (m) => toward(m.apologies, 15),
  },
  {
    id: 'ctrl_z',
    title: 'Ctrl+Z Enthusiast',
    icon: 'undo',
    earned: (m) => m.rollbacks >= 10,
    detail: (m) => plural(m.rollbacks, 'emergency rollback'),
    heat: (m) => log(m.rollbacks, 10, 100),
    near: (m) => toward(m.rollbacks, 10),
  },
  {
    id: 'monogamous',
    title: 'Monogamous',
    icon: 'heart',
    earned: (m) => m.topModelShare >= 80,
    detail: (m) => `${pctText(m.topModelShare)}% of the year on one model`,
    heat: (m) => lin(m.topModelShare, 80, 100),
    near: (m) => toward(m.topModelShare, 80),
    pad: (m) => (m.models <= 1 ? 'No second model on record' : null),
  },
  {
    id: 'model_tourist',
    title: 'Model Tourist',
    icon: 'compass',
    earned: (m) => m.models >= 12,
    detail: (m) => `${plural(m.models, 'model')} tried in one year`,
    heat: (m) => log(m.models, 12, 40),
    near: (m) => (m.models >= 2 ? toward(m.models, 12) : null),
  },
  {
    id: 'wall_of_text',
    title: 'Wall of Text',
    icon: 'scroll',
    earned: (m) => m.median >= 350,
    detail: (m) => `Median prompt ${int(m.median)} characters`,
    heat: (m) => log(m.median, 350, 2000),
    near: (m) => (m.median > 95 ? toward(m.median, 350) : null),
  },
  {
    id: 'few_words',
    title: 'Short & Blunt',
    icon: 'message',
    earned: (m) => m.median > 0 && m.median <= 95 && m.shortPct >= 8,
    detail: (m) => `${int(m.median)}-char median prompt`,
    heat: (m) => (lin(95 - m.median, 0, 75) + lin(m.shortPct, 8, 40)) / 2,
    near: (m) => (m.median > 0 && m.median <= 200 ? clamp(95 / m.median) * (0.5 + 0.5 * clamp(m.shortPct / 8)) : null),
    pad: (m) => (m.median === 0 && m.longest === 0 ? 'Nothing long on record' : null),
  },
  {
    id: 'potty_mouth',
    title: 'Sailor',
    icon: 'anchor',
    earned: (m) => m.swearRate >= 3 && m.swears >= 20,
    detail: (m) => `1 swear every ${plural(m.swearEvery, 'prompt')}`,
    heat: (m) => lin(m.swearRate, 3, 15),
    near: (m) => (m.swears > 0 && m.swearRate > 0 && m.swearEvery > 0 ? Math.min(clamp(m.swearRate / 3), clamp(m.swears / 20)) : null),
  },
  {
    id: 'polite_survivor',
    title: 'Polite Survivor',
    icon: 'shield',
    earned: (m) => m.polite > m.impatient,
    detail: () => 'More pleases than complaints',
    // lopsidedness, scaled down when it rests on a handful of prompts
    heat: (m) => (m.impatient ? log(m.polite / m.impatient, 1, 5) : 1) * clamp(m.polite / 20),
    near: (m) => (m.polite > 0 ? clamp(m.polite / Math.max(m.impatient, 1)) : null),
    nearDetail: (m) => `${plural(m.polite, 'polite prompt')} on record`,
    pad: (m) => (m.polite === 0 && m.impatient === 0 ? 'No complaints on record' : null),
  },
  {
    id: 'weekend_warrior',
    title: 'Weekend Warrior',
    icon: 'calendar',
    earned: (m) => m.weekend >= 30,
    detail: (m) => `${pctText(m.weekend)}% of ${m.weekendUnit} on Sat & Sun`,
    heat: (m) => lin(m.weekend, 30, 60),
    near: (m) => toward(m.weekend, 30),
  },
  {
    id: 'marathon_runner',
    title: 'Marathon Runner',
    icon: 'flame',
    earned: (m) => m.turns >= 500 || m.streak >= 21,
    detail: marathonDetail,
    heat: (m) => Math.max(log(m.turns, 500, 5000), log(m.streak, 21, 120)),
    near: (m) => (m.turns > 0 || m.streak > 0 ? Math.max(clamp(m.turns / 500), clamp(m.streak / 21)) : null),
  },
  {
    id: 'caps_lock',
    title: 'Caps Lock Victim',
    icon: 'megaphone',
    earned: (m) => m.yells >= 10,
    detail: (m) => `Yelled in ALL CAPS ${times(m.yells)}`,
    heat: (m) => log(m.yells, 10, 100),
    near: (m) => toward(m.yells, 10),
  },
  {
    id: 'question_crisis',
    title: 'Question Mark Crisis',
    icon: 'question',
    earned: (m) => m.panic >= 10,
    detail: (m) => `${plural(m.panic, 'prompt')} with ??? or !!!`,
    heat: (m) => log(m.panic, 10, 100),
    near: (m) => toward(m.panic, 10),
  },
  {
    id: 'retry_veteran',
    title: 'Retry Veteran',
    icon: 'refresh',
    earned: (m) => m.retries >= 100,
    detail: (m) => `${plural(m.retries, 'prompt')} with still, wrong, again`,
    heat: (m) => log(m.retries, 100, 1000),
    near: (m) => toward(m.retries, 100),
  },
  {
    id: 'token_whale',
    title: 'Token Whale',
    icon: 'waves',
    earned: (m) => m.tokens >= 5e9,
    detail: (m) => `${tokensText(m.tokens)} tokens processed`,
    heat: (m) => log(m.tokens, 5e9, 5e10),
    near: (m) => toward(m.tokens, 5e9),
  },
  {
    id: 'touches_grass',
    title: 'Touches Grass',
    icon: 'sun',
    earned: (m) => m.activeDays < 90 && m.tokens < 5e8,
    detail: () => 'Healthy relationship with sunlight',
    // fewer active days = further past the bar; no day count at all proves nothing either way
    heat: (m) => (m.activeDays > 0 ? lin(90 - m.activeDays, 0, 90) : 0),
    near: (m) => (m.tokens < 5e8 && m.activeDays >= 90 ? clamp(90 / m.activeDays) : null),
    nearDetail: (m) => (m.daysInPeriod > m.activeDays ? `Took ${plural(m.daysInPeriod - m.activeDays, 'day')} off` : `${plural(m.activeDays, 'active day')} on record`),
  },
];

/** id, title and icon of all twenty awards, in pool order. */
export const AWARD_POOL = POOL.map(({ id, title, icon }) => ({ id, title, icon }));
/** Every icon key an award can carry: the renderer needs one glyph per key. */
export const AWARD_ICONS = [...new Set(POOL.map((a) => a.icon))];

/**
 * The awards of a payload.
 *
 * Earned awards score 50..100: 50 at the bar, 100 at a value that is extreme for anyone. The top
 * four are shown. When fewer than four are earned the list is filled, in this order, with
 *   1. the unearned awards the numbers come closest to (score 1..49, a line that is still true),
 *   2. awards with a line that holds when nothing is recorded (score 0),
 * so a minimal payload still gets four. Filled-in awards carry `earned: false`.
 *
 * @param {object} payload
 * @param {{rhythm?: object, economy?: object}} [computed]  results of computeRhythmFromPayload and
 *        computeEconomyAndUnits when the caller already has them. No award reads `economy` yet.
 * @returns {{year: number|null, awards: object[], earned: object[], earned_count: number, pool_size: number}}
 *          awards = the four to draw; earned = every earned award, best first.
 */
export function computeAwards(payload, { rhythm } = {}) {
  const p = payload ?? {};
  const m = readMetrics(p, rhythm ?? computeRhythmFromPayload(p));
  const make = (a, detail, score, isEarned) => ({ id: a.id, title: a.title, detail, icon: a.icon, score: r1(score), earned: isEarned });
  const byScore = (x, y) => y.score - x.score;

  const earned = [];
  const rest = [];
  for (const a of POOL) {
    const detail = a.earned(m) ? a.detail(m) : null;
    if (detail) earned.push(make(a, detail, 50 + 50 * clamp(a.heat(m)), true));
    else rest.push(a);
  }
  earned.sort(byScore); // stable: ties keep pool order

  const awards = earned.slice(0, AWARDS_SHOWN);
  const fill = (candidates) => {
    for (const c of candidates) if (awards.length < AWARDS_SHOWN && !awards.some((a) => a.id === c.id)) awards.push(c);
  };
  if (awards.length < AWARDS_SHOWN) {
    const close = [];
    for (const a of rest) {
      const n = a.near(m);
      const detail = n === null ? null : (a.nearDetail ?? a.detail)(m);
      if (detail) close.push(make(a, detail, Math.max(1, Math.min(49, 49 * n)), false));
    }
    fill(close.sort(byScore));
    fill(rest.filter((a) => a.pad?.(m)).map((a) => make(a, a.pad(m), 0, false)));
    // last resort, for a payload that is neither empty nor informative: the plain count
    fill(rest.map((a) => [a, (a.nearDetail ?? a.detail)(m)]).filter(([, detail]) => detail).map(([a, detail]) => make(a, detail, 0, false)));
  }

  return {
    year: Number.isInteger(p.meta?.year ?? p.year) ? (p.meta?.year ?? p.year) : null,
    awards,
    earned,
    earned_count: earned.length,
    pool_size: POOL.length,
  };
}
