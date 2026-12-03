// GENERATED from src/hash.mjs by scripts/sync-web.mjs. Do not edit: change the source and re-run.
// Zero-server sharing: the share card data lives in the URL fragment (#d=...), which browsers
// never send to a server. deflate-raw + base64url of a compact array-packed subset of the payload.
//
// This file uses only web-standard APIs (CompressionStream, TextEncoder, btoa), so the exact same
// module runs in Node >= 18 and in the browser viewer.

async function pipe(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64Url(s) {
  const b64 = s.replaceAll('-', '+').replaceAll('_', '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Any JSON value -> compact URL-safe string. */
export async function encodeHash(value) {
  const json = new TextEncoder().encode(JSON.stringify(value));
  return toBase64Url(await pipe(json, new CompressionStream('deflate-raw')));
}

/** Inverse of encodeHash. Accepts "#d=...", "d=..." or the bare string. */
export async function decodeHash(hash) {
  const s = String(hash).replace(/^#/, '').replace(/^d=/, '');
  const bytes = await pipe(fromBase64Url(s), new DecompressionStream('deflate-raw'));
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function shareUrl(base, encoded) {
  return `${String(base).replace(/#.*$/, '')}#d=${encoded}`;
}

/** "@name" (letters, digits, underscore, dot, dash; 30 at most) or null. Anything else is dropped. */
export function cleanHandle(h) {
  const m = /^@?([A-Za-z0-9_.-]{1,30})$/.exec(String(h ?? '').trim());
  return m ? `@${m[1]}` : null;
}

// ----------------------------------------------------------------------------- compact share schema
// millions of tokens: whole millions for big numbers, three decimals below 100M so a light year is not rounded to zero
const M = (tokens) => (tokens >= 1e8 ? Math.round(tokens / 1e6) : Math.round(tokens / 1e3) / 1e3);
const m6 = (tokensM) => Math.round(tokensM * 1e6);

/**
 * Pack the canonical payload into the compact share object (arrays, short keys, rounded numbers).
 * Contains aggregates only; project names are included only when the payload already has them
 * (i.e. the user passed --include-projects). `handle` is the optional @name printed on the cards.
 */
export function packShare(p, { handle = p.handle } = {}) {
  const h = p.headline;
  const { command: a, vibe, stack: b } = p.compass;
  const pk = p.peak_chaos;
  const share = {
    v: 1,
    y: p.meta.year,
    t: [
      M(h.total_tokens),
      Math.round(h.est_api_cost_usd),
      h.providers,
      h.models_used,
      h.active_days,
      h.longest_streak_days,
      h.human_prompts,
      h.subagents_spawned,
      h.tool_calls,
      h.cache_hit_rate_pct,
      h.sessions,
      h.estimated_share_of_total_pct,
      h.days_in_period,
      M(h.output_tokens),
    ],
    p: p.top_providers.slice(0, 6).map((x) => [x.label, x.share_pct, Math.round(x.cost_usd), M(x.total_tokens), x.top_model_display]),
    m: p.top_models.slice(0, 6).map((x) => [x.display_name, x.share_pct, M(x.total_tokens), x.provider]),
    e: {
      n: p.eras.models.map((x) => x.short_name),
      // per month: total (M tokens), then each series' share in permille (top models..., Other)
      r: p.eras.months.map((mo) => [p.web_export ? mo.total_tokens : M(mo.total_tokens), ...p.eras.series.map((s) => Math.round((mo.share_pct[s] ?? 0) * 10))]),
      c: p.eras.chapters.map((c) => [Number(c.start_month.slice(5)), Number(c.end_month.slice(5)), c.title, c.dominant_share_pct, c.share_of_year_pct]),
    },
    // three compasses in five numbers: vibe and stack share one x (nerd_vs_saas)
    c: [a.point.x, a.point.y, b.point.x, vibe.point.y, b.point.y, a.archetype, vibe.archetype, b.archetype],
    x: [
      a.x.metrics.median_prompt_chars,
      a.x.metrics.tool_calls_per_prompt,
      a.x.metrics.subagents_per_100_prompts,
      a.x.metrics.steering_rate_pct,
      a.y.metrics.impatient_to_polite_ratio,
      a.y.metrics.please_per_100_prompts,
      a.y.metrics.swear_rate_pct,
      b.x.metrics.science_systems_prompts,
      b.x.metrics.saas_product_prompts,
      b.y.metrics.effective_providers,
    ],
    val: p.values.map((v) => [v.label, v.stat]),
    k: {
      d: pk.busiest_token_day ? [pk.busiest_token_day.date, M(pk.busiest_token_day.tokens), pk.busiest_token_day.pct_of_year, pk.busiest_token_day.top_model_display] : null,
      p: pk.busiest_prompt_day ? [pk.busiest_prompt_day.date, pk.busiest_prompt_day.prompts] : null,
      s: [pk.longest_streak.days, pk.longest_streak.start, pk.longest_streak.end],
      l: pk.longest_session ? [pk.longest_session.messages, pk.longest_session.duration_hours, pk.longest_session.active_hours, pk.longest_session.date] : null,
      h: pk.hourly_prompts_local,
      n: [pk.night_owl_pct_22_06, pk.night_owl_pct_00_05],
    },
    o: [p.survival_odds.odds_pct, p.survival_odds.verdict],
    ar: p.archetype.name,
  };
  const rf = p.reflexes;
  if (rf) {
    share.rf = [
      rf.top_commands.slice(0, 5).map((c) => [c.phrase, c.count]),
      rf.short_prompts_pct,
      rf.p95_chars,
      rf.max_chars,
      rf.actions_per_prompt,
      rf.apologies_count,
      rf.rollback_count,
      rf.all_caps_yells,
      rf.panic_punctuation,
      rf.retry_loop_count,
      rf.short_prompts_count,
    ];
  }
  const sj = p.swear_jar;
  if (sj) {
    share.sw = [
      sj.total_occurrences,
      sj.prompts_with_swears,
      sj.one_every_n_prompts,
      sj.top_word ? [sj.top_word.word, sj.top_word.lang, sj.top_word.count] : null,
      sj.by_lang.map((l) => [l.lang, l.count, (l.words ?? []).slice(0, 8).map((w) => [w.word, w.count])]),
      sj.top_strong_word ? [sj.top_strong_word.word, sj.top_strong_word.lang, sj.top_strong_word.count] : null,
    ];
  }
  const hm = p.heatmap;
  if (hm) {
    // trailing inactive days (the rest of the year) are dropped and padded back on unpack
    share.hm = [hm.levels.replace(/0+$/, ''), hm.peak_day_index, hm.streak_start_index, hm.streak_end_index, hm.basis === 'tokens' ? 1 : 0, hm.last_day_index];
  }
  // what the cards print beyond the headline numbers: dates, accounts, the polite / impatient word counts
  share.xt = [
    p.meta.first_activity ? p.meta.first_activity.slice(5) : null,
    p.meta.last_activity ? p.meta.last_activity.slice(5) : null,
    h.accounts ?? h.providers,
    h.total_tokens,
    Math.floor(p.t3_code?.agent_run_hours ?? 0),
    h.output_tokens ?? 0,
  ];
  // prompts per weekday, Monday first: the weekly clock is exact on a shared link too
  const wd = weekdayCounts(p.prompts?.weekday_local ?? p.weekday_counts);
  if (wd) share.wd = wd;
  const au = p.prompt_audit;
  if (au) {
    const top3 = (words, keys) =>
      keys
        .map((k) => [k, words[k]?.prompts ?? 0])
        .filter(([, n]) => n > 0)
        .sort((x, y) => y[1] - x[1])
        .slice(0, 3);
    share.tk = [
      au.politeness.prompts_with_please_or_thanks,
      au.frustration.prompts_with_why_fix_or_still,
      top3(au.politeness.words, ['please', 'por favor', 'thanks', 'gracias']),
      top3(au.frustration.words, ['why', 'por qué', 'fix', 'arregla', 'still', 'todavía/aún']),
      au.language.prompts_with_any_spanish,
      au.prompts_audited,
      au.politeness.prompts_with_please,
    ];
  }
  // chat exports (ChatGPT, Claude.ai) have messages instead of tokens; e.r then holds messages per month
  const wx = p.web_export;
  if (wx) {
    share.wx = [wx.source, wx.conversations, wx.user_messages, wx.assistant_messages, wx.words_typed, wx.words_received];
    // a "copy this prompt" reply: the assistant's own estimate from chat memory, not a parsed export
    if (p.is_memory_estimate) share.wx.push(1, (wx.top_topics ?? []).slice(0, 5));
  }
  if (cleanHandle(handle)) share.hd = cleanHandle(handle);
  if (p.agent) share.ag = [p.agent.archetype, p.agent.roast];
  if (Array.isArray(p.top_projects_by_tokens)) share.pj = p.top_projects_by_tokens.slice(0, 5).map((x) => [x.project, M(x.total_tokens)]);
  return share;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** Seven whole counts, Monday first, from { Mon: n, ... } or an array. null when there is nothing to carry. */
function weekdayCounts(w) {
  if (!w || typeof w !== 'object') return null;
  const out = WEEKDAYS.map((d, i) => {
    const n = Number(Array.isArray(w) ? w[i] : w[d]);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  });
  return out.some((n) => n > 0) ? out : null;
}

function unpackHeatmap(year, [levels, peak, streakStart, streakEnd, tokenBasis, lastDay]) {
  const days = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365;
  return {
    year,
    days,
    basis: tokenBasis ? 'tokens' : 'prompts',
    levels: levels.padEnd(days, '0'),
    peak_day_index: peak,
    streak_start_index: streakStart,
    streak_end_index: streakEnd,
    last_day_index: lastDay,
  };
}

/** Expand a compact share object back into named fields (what the viewer renders). */
export function unpackShare(s) {
  if (!s || s.v !== 1) throw new Error('unsupported share payload version');
  const [tokensM, cost, providers, models, activeDays, streak, prompts, subagents, toolCalls, cacheHit, sessions, estPct, daysInPeriod, outputM] = s.t;
  const series = [...s.e.n, 'Other'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const range = (a, b) => (a === b ? MONTHS[a - 1] : `${MONTHS[a - 1]}–${MONTHS[b - 1]}`);
  const xt = s.xt ?? [];
  const day = (md) => (md ? `${s.y}-${md}` : null);
  const counted = (list) => (list ?? []).map(([word, count]) => ({ word, count }));
  return {
    version: s.v,
    year: s.y,
    handle: cleanHandle(s.hd),
    period: { first_activity: day(xt[0]), last_activity: day(xt[1]) },
    web: s.wx
      ? { source: s.wx[0], conversations: s.wx[1], user_messages: s.wx[2], assistant_messages: s.wx[3], messages: s.wx[2] + s.wx[3], words_typed: s.wx[4], words_received: s.wx[5], topics: Array.isArray(s.wx[7]) ? s.wx[7].filter((t) => typeof t === 'string').slice(0, 5) : [] }
      : null,
    // true when the numbers are an assistant's estimate from its memory of the chats (the phone path)
    is_memory_estimate: !!(s.wx && s.wx[6]),
    totals: {
      total_tokens: m6(tokensM),
      total_tokens_exact: xt[3] ?? m6(tokensM),
      accounts: xt[2] ?? providers,
      agent_run_hours: xt[4] ?? 0,
      est_api_cost_usd: cost,
      providers,
      models_used: models,
      active_days: activeDays,
      days_in_period: daysInPeriod,
      longest_streak_days: streak,
      human_prompts: prompts,
      subagents_spawned: subagents,
      tool_calls: toolCalls,
      cache_hit_rate_pct: cacheHit,
      sessions,
      estimated_share_of_total_pct: estPct,
      output_tokens: xt[5] > 0 ? xt[5] : m6(outputM),
    },
    providers: s.p.map(([label, share_pct, cost_usd, t, top_model]) => ({ label, share_pct, cost_usd, total_tokens: m6(t), top_model })),
    models: s.m.map(([display_name, share_pct, t, provider]) => ({ display_name, share_pct, total_tokens: m6(t), provider })),
    eras: {
      series,
      months: s.e.r.map(([t, ...permille], i) => ({
        month: `${s.y}-${String(i + 1).padStart(2, '0')}`,
        label: MONTHS[i],
        total_tokens: s.wx ? 0 : m6(t),
        messages: s.wx ? t : null,
        share_pct: Object.fromEntries(series.map((name, j) => [name, (permille[j] ?? 0) / 10])),
      })),
      chapters: s.e.c.map(([a, b, title, dominant_share_pct, share_of_year_pct]) => ({
        start_month: a,
        end_month: b,
        label: range(a, b),
        title,
        name: `${range(a, b)} · ${title}`,
        dominant_share_pct,
        share_of_year_pct,
      })),
    },
    compass: {
      command: { x: s.c[0], y: s.c[1], archetype: s.c[5] },
      vibe: { x: s.c[2], y: s.c[3], archetype: s.c[6] },
      stack: { x: s.c[2], y: s.c[4], archetype: s.c[7] },
      metrics: {
        median_prompt_chars: s.x[0],
        tool_calls_per_prompt: s.x[1],
        subagents_per_100_prompts: s.x[2],
        steering_rate_pct: s.x[3],
        impatient_to_polite_ratio: s.x[4],
        please_per_100_prompts: s.x[5],
        swear_rate_pct: s.x[6],
        science_systems_prompts: s.x[7],
        saas_product_prompts: s.x[8],
        effective_providers: s.x[9],
      },
    },
    values: ['command', 'workflow', 'domain', 'loyalty', 'verbosity', 'profanity'].map((key, i) => ({ key, label: s.val[i][0], stat: s.val[i][1] })),
    peak_chaos: {
      busiest_token_day: s.k.d && { date: s.k.d[0], tokens: m6(s.k.d[1]), pct_of_year: s.k.d[2], top_model: s.k.d[3] },
      busiest_prompt_day: s.k.p && { date: s.k.p[0], prompts: s.k.p[1] },
      longest_streak: { days: s.k.s[0], start: s.k.s[1], end: s.k.s[2] },
      longest_session: s.k.l && { messages: s.k.l[0], duration_hours: s.k.l[1], active_hours: s.k.l[2], date: s.k.l[3] },
      hourly_prompts_local: s.k.h,
      night_owl_pct_22_06: s.k.n[0],
      night_owl_pct_00_05: s.k.n[1],
    },
    reflexes: s.rf
      ? {
          top_command: s.rf[0][0] ? { phrase: s.rf[0][0][0], count: s.rf[0][0][1] } : null,
          top_commands: s.rf[0].map(([phrase, count]) => ({ phrase, count })),
          median_chars: s.x[0],
          short_prompts_pct: s.rf[1],
          p95_chars: s.rf[2],
          max_chars: s.rf[3],
          actions_per_prompt: s.rf[4],
          apologies_count: s.rf[5],
          rollback_count: s.rf[6],
          all_caps_yells: s.rf[7],
          panic_punctuation: s.rf[8],
          retry_loop_count: s.rf[9],
          short_prompts_count: s.rf[10] ?? Math.round((s.rf[1] * prompts) / 100),
        }
      : null,
    swear_jar: s.sw
      ? {
          total_occurrences: s.sw[0],
          prompts_with_swears: s.sw[1],
          swear_rate_pct: s.x[6],
          one_every_n_prompts: s.sw[2],
          top_word: s.sw[3] ? { word: s.sw[3][0], lang: s.sw[3][1], count: s.sw[3][2] } : null,
          top_strong_word: s.sw[5] ? { word: s.sw[5][0], lang: s.sw[5][1], count: s.sw[5][2] } : null,
          by_lang: s.sw[4].map(([lang, count, words]) => ({ lang, count, words: counted(words) })),
        }
      : null,
    talk: s.tk
      ? {
          polite_prompts: s.tk[0],
          impatient_prompts: s.tk[1],
          polite_words: counted(s.tk[2]),
          impatient_words: counted(s.tk[3]),
          spanish_prompts: s.tk[4],
          prompts_audited: s.tk[5],
          please_prompts: s.tk[6],
        }
      : null,
    heatmap: s.hm ? unpackHeatmap(s.y, s.hm) : null,
    // absent on links made before the weekly clock: the card then reads active days off the heatmap
    weekday_counts: Array.isArray(s.wd) ? weekdayCounts(s.wd) : null,
    survival_odds: { odds_pct: s.o[0], verdict: s.o[1] },
    archetype: s.ar,
    agent: s.ag ? { archetype: s.ag[0], roast: s.ag[1] } : null,
    projects: s.pj ? s.pj.map(([project, t]) => ({ project, total_tokens: m6(t) })) : null,
  };
}
