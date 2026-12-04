// Orchestrates the adapters, merges every account/profile by provider and builds the canonical
// LLM Wrapped payload (schemaVersion 1). Everything in the payload is an aggregate.
import { basename, join } from 'node:path';
import { createGuard } from './fsguard.mjs';
import { createPricing } from './pricing.mjs';
import { runInWorker } from './parallel.mjs';
import { readClaude } from './adapters/claude.mjs';
import { readCodex } from './adapters/codex.mjs';
import { readT3, loadScanCache } from './adapters/t3.mjs';
import { readOpenCode } from './adapters/opencode.mjs';
import { readGemini } from './adapters/gemini.mjs';
import { readGrok } from './adapters/grok.mjs';
import { readPi } from './adapters/pi.mjs';
import { dedupePrompts, promptStats, promptAudit, findMetaPrompts, domainHits } from './prompts.mjs';
import { buildCompass, buildValues, survivalOdds } from './compass.mjs';
import { buildEras } from './eras.mjs';
import { buildHeatmap } from './heatmap.mjs';
import { computeRhythmFromPayload } from './rhythm.mjs';
import { computeEconomyAndUnits } from './economy.mjs';
import { computeAwards } from './awards.mjs';
import {
  makePeriod,
  localDay,
  localHour,
  normModel,
  prettyModel,
  foldProvider,
  PROVIDER_LABEL,
  tokDict,
  humanTokens,
  longestStreak,
  activeHours,
  dayDiff,
  bump,
} from './util.mjs';

export const SCHEMA_VERSION = 1;
export const TOOL_VERSION = '0.1.0';

const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const pct = (a, b, digits = 2) => (b ? Math.round((100 * a * 10 ** digits) / b) / 10 ** digits : 0);
const total4 = (r) => r.inp + r.cr + r.cw + r.out;
const newTok = () => ({ inp: 0, cr: 0, cw: 0, out: 0, cost: 0, est: 0, calls: 0 });
const addTok = (c, r, cost = 0) => {
  c.inp += r.inp;
  c.cr += r.cr;
  c.cw += r.cw;
  c.out += r.out;
  c.cost += cost;
};
const tokens = (c) => tokDict(c.inp, c.cr, c.cw, c.out);
const sub = (map, key, make) => {
  let v = map.get(key);
  if (!v) map.set(key, (v = make()));
  return v;
};
const sortedObj = (map, f = (v) => v) => Object.fromEntries([...map.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, f(v)]));

// ----------------------------------------------------------------------------- project names (opt-in only)
function projectNamer(home, projRoots) {
  const enc = (p) => p.replace(/[^A-Za-z0-9]/g, '-');
  const roots = [...projRoots].filter((r) => r.root && r.root !== home).sort((a, b) => b.root.length - a.root.length);
  const encHome = enc(home);
  return (proj) => {
    if (!proj) return '(unattributed)';
    if (proj.name) return proj.name;
    const cwd = proj.cwd ? proj.cwd.replace(/\/+$/, '') : null;
    if (cwd) {
      const wt = cwd.match(/\/\.t3\/worktrees\/([^/]+)/);
      if (wt) return wt[1];
      if (cwd.includes('/.t3/scratch')) return '(scratch)';
      for (const r of roots) if (cwd === r.root || cwd.startsWith(`${r.root}/`)) return r.title;
      if (cwd === home) return '(home)';
      return basename(cwd) || '(unattributed)';
    }
    const d = proj.claudeDir;
    if (d) {
      const wt = d.match(/--t3-worktrees-(.+?)-t3-[0-9a-f]{8}/);
      if (wt) return wt[1];
      if (d.startsWith(`${encHome}--t3-scratch`)) return '(scratch)';
      for (const r of roots) {
        const e = enc(r.root);
        if (d === e || d.startsWith(`${e}-`)) return r.title;
      }
      if (d === encHome) return '(home)';
      return d.startsWith(`${encHome}-`) ? d.slice(encHome.length + 1) : d;
    }
    return '(unattributed)';
  };
}

async function readT3Offloaded(guard, period, parallel) {
  if (parallel && guard.exists(join(guard.home, '.t3', 'userdata', 'statev2.sqlite'))) {
    try {
      const { result, audit } = await runInWorker('t3', { home: guard.home, year: period.year, until: period.endMs });
      guard.absorb(audit);
      return result;
    } catch {
      /* worker threads unavailable: read in this thread */
    }
  }
  return readT3(guard, period);
}

// ----------------------------------------------------------------------------- main
/**
 * @param {{home?: string, year?: number, until?: number, includeProjects?: boolean, agent?: object, parallel?: boolean}} options
 * @returns {Promise<{payload: object, audit: object}>}
 */
export async function buildWrapped(options = {}) {
  const now = Date.now();
  const year = options.year ?? new Date(now).getFullYear();
  const period = makePeriod(year, options.until ?? now);
  const guard = createGuard({ home: options.home });
  const pricing = createPricing(guard);

  // ---- read everything (read-only, allowlisted). The two heavy reads (Codex session files and the
  // T3 SQLite store) run in worker threads while this thread scans the Claude transcripts.
  const parallel = options.parallel ?? true;
  const codexJob = readCodex(guard, period, { parallel });
  const t3Job = readT3Offloaded(guard, period, parallel);
  const scan = loadScanCache(guard);
  const claude = readClaude(guard, period, scan);
  const opencode = await readOpenCode(guard, period);
  const gemini = readGemini(guard, period);
  const grok = readGrok(guard, period);
  const pi = readPi(guard, period);
  const [codex, t3] = await Promise.all([codexJob, t3Job]);

  const records = [
    ...(claude?.records ?? []),
    ...(codex?.records ?? []),
    ...(opencode?.records ?? []),
    ...(gemini?.records ?? []),
    ...(grok?.records ?? []),
    ...(pi?.records ?? []),
    ...(t3?.records ?? []),
  ];
  const estimates = claude?.estimates ?? [];

  // ---- aggregate
  const prov = new Map(); // provider -> { tok, models: Map, days: Set, calls }
  const models = new Map(); // model -> { tok, byProvider: Map }
  const daily = new Map(); // day -> Map(provider -> tokens)
  const dayModel = new Map(); // day -> Map(model -> tokens)
  const monthModel = new Map();
  const monthEstimated = new Map();
  const spreadDays = new Set(); // days whose tokens were spread from a yearly total: never "busiest"
  const hourTok = new Array(24).fill(0);
  const sessionTs = new Map();
  const recTs = [];
  const makeProv = () => ({ tok: newTok(), models: new Map(), days: new Set() });
  const makeModel = () => ({ tok: newTok(), byProvider: new Map() });

  const account = (provider, model, day, r, cost, estimated) => {
    const t = total4(r);
    const p = sub(prov, provider, makeProv);
    addTok(p.tok, r, cost);
    addTok(sub(p.models, model, newTok), r, cost);
    p.days.add(day);
    const m = sub(models, model, makeModel);
    addTok(m.tok, r, cost);
    bump(m.byProvider, provider, t);
    bump(sub(daily, day, () => new Map()), provider, t);
    bump(sub(dayModel, day, () => new Map()), model, t);
    const month = day.slice(0, 7);
    bump(sub(monthModel, month, () => new Map()), model, t);
    if (estimated) {
      p.tok.est += t;
      m.tok.est += t;
      bump(monthEstimated, month, t);
    }
  };

  for (const r of records) {
    const cost = pricing.costOf(r.rawModel, r.inp, r.cr, r.cw, r.out, r.cw1h);
    account(r.provider, r.model, r.day, r, cost, false);
    prov.get(r.provider).tok.calls += r.calls ?? 1;
    hourTok[localHour(r.ts)] += total4(r);
    recTs.push(r.ts);
    sub(sessionTs, `${r.provider}|${r.session}`, () => []).push(r.ts);
  }
  for (const e of estimates) {
    if (!period.hasDay(e.day)) continue;
    const cost = pricing.costOf(e.model, e.inp, e.cr, e.cw, e.out, 0);
    account('claude', normModel(e.model), e.day, e, cost, true);
    if (e.spread) spreadDays.add(e.day);
  }
  for (const d of claude?.statsDays ?? []) sub(prov, 'claude', makeProv).days.add(d);

  // ---- prompts
  const allPrompts = [...(t3?.prompts ?? []), ...(claude?.prompts ?? []), ...(codex?.prompts ?? []), ...(gemini?.prompts ?? []), ...(grok?.prompts ?? []), ...(pi?.prompts ?? [])];
  const { uniq, rawBySource } = dedupePrompts(allPrompts);
  const { stats: prompts, byDay: promptsByDay, reflexes } = promptStats(uniq, rawBySource);
  const meta = findMetaPrompts(uniq);
  const audit = promptAudit(uniq.filter((_, i) => !meta.has(i)));
  audit.total_unique_human_prompts = uniq.length;
  audit.excluded_meta_prompts = {
    prompts: meta.size,
    reason: 'prompts that list the audited words (mentions, not use), plus the rest of the same thread, are left out of every count in prompt_audit',
  };
  const promptTs = uniq.map((p) => p.ts);

  // ---- totals
  const tot = newTok();
  for (const p of prov.values()) addTok(tot, p.tok, p.tok.cost);
  const totals = tokens(tot);
  const grand = totals.total;
  const totalCost = tot.cost;
  const cacheHit = totals.cache_read / Math.max(totals.input + totals.cache_read + totals.cache_create, 1);
  const estTokens = [...prov.values()].reduce((a, p) => a + p.tok.est, 0);

  // ---- T3 counts folded by provider
  const t3s = t3?.summary ?? null;
  const subagents = (t3s ? t3s.subagents_spawned : (claude?.subagentSessions ?? 0) + (codex?.subagentSessions ?? 0)) + (pi?.subagents ?? 0);
  const toolCalls = (t3s ? t3s.tool_calls : (claude?.toolCalls ?? 0)) + (pi?.toolCalls ?? 0);

  // ---- sessions
  const sessionsBy = {
    claude: claude?.sessions ?? 0,
    codex: codex?.sessions ?? 0,
    opencode: opencode?.sessions ?? 0,
    gemini: gemini?.sessions ?? 0,
    grok: grok?.sessions ?? 0,
    pi: pi?.sessions ?? 0,
  };
  for (const key of prov.keys()) if (!(key in sessionsBy)) sessionsBy[key] = t3s?.threads_by_provider[key] ?? 0;

  // ---- models
  const modelList = [...models.entries()]
    .map(([model, e]) => {
      const byProv = [...e.byProvider.entries()].sort((a, b) => b[1] - a[1]);
      const tk = tokens(e.tok);
      return {
        model,
        display_name: prettyModel(model),
        tokens: tk,
        total_tokens: tk.total,
        share_pct: pct(tk.total, grand),
        cost_usd: r2(e.tok.cost),
        provider: PROVIDER_LABEL[byProv[0][0]],
        providers: byProv.map(([k]) => PROVIDER_LABEL[k]),
        estimated_share_pct: pct(e.tok.est, tk.total, 1),
      };
    })
    .sort((a, b) => b.total_tokens - a.total_tokens);
  modelList.forEach((m, i) => (m.rank = i + 1));
  const byCost = [...modelList].sort((a, b) => b.cost_usd - a.cost_usd);
  const modelProvider = new Map(modelList.map((m) => [m.model, m.provider]));

  // ---- providers merged
  const providersMerged = {};
  for (const [key, p] of prov) {
    const tk = tokens(p.tok);
    if (tk.total <= 0) continue;
    const days = [...p.days].filter((d) => period.hasDay(d)).sort();
    const mlist = [...p.models.entries()].map(([m, c]) => [m, tokens(c), c.cost]).sort((a, b) => b[1].total - a[1].total);
    providersMerged[key] = {
      label: PROVIDER_LABEL[key],
      key,
      accounts_merged: key === 'claude' ? (claude?.profiles ?? 1) : 1,
      tokens: tk,
      total_tokens: tk.total,
      share_pct: pct(tk.total, grand),
      cost_usd: r2(p.tok.cost),
      cost_share_pct: pct(p.tok.cost, totalCost),
      cache_hit_rate_pct: pct(tk.cache_read, Math.max(tk.input + tk.cache_read + tk.cache_create, 1)),
      estimated_share_pct: pct(p.tok.est, tk.total, 1),
      sessions: sessionsBy[key] ?? 0,
      api_calls_measured: p.tok.calls,
      active_days: days.length,
      first_day: days[0] ?? null,
      last_day: days[days.length - 1] ?? null,
      t3_threads: t3s?.threads_by_provider[key] ?? 0,
      t3_runs: t3s?.runs_by_provider[key] ?? 0,
      t3_subagents: t3s?.subagents_by_provider[key] ?? 0,
      models_used: mlist.length,
      top_model: mlist[0][0],
      top_model_display: prettyModel(mlist[0][0]),
      models: Object.fromEntries(
        mlist.map(([m, t, cost]) => [m, { display_name: prettyModel(m), tokens: t, total_tokens: t.total, cost_usd: r2(cost) }]),
      ),
    };
  }
  const topProviders = Object.values(providersMerged)
    .sort((a, b) => b.total_tokens - a.total_tokens)
    .map((p, i) => {
      p.rank = i + 1;
      const { label, key, total_tokens, share_pct, cost_usd, cost_share_pct, sessions, active_days, top_model, top_model_display, models_used } = p;
      return { label, key, total_tokens, share_pct, cost_usd, cost_share_pct, sessions, active_days, top_model, top_model_display, models_used, rank: i + 1 };
    });
  const accounts = Object.values(providersMerged).reduce((a, p) => a + p.accounts_merged, 0);

  // ---- days, streaks, months
  const allDays = new Set();
  for (const p of prov.values()) for (const d of p.days) allDays.add(d);
  for (const ts of t3?.activityTs ?? []) allDays.add(localDay(ts));
  for (const d of promptsByDay.keys()) allDays.add(d);
  for (const d of [...allDays]) if (!period.hasDay(d)) allDays.delete(d);
  const streak = longestStreak(allDays);
  const daysInPeriod = dayDiff(period.startDay, period.endDay) + 1;

  const sumMap = (m) => {
    let t = 0;
    for (const v of m.values()) t += v;
    return t;
  };
  const dayTotals = new Map([...daily.entries()].map(([d, m]) => [d, sumMap(m)]));
  let busiest = null;
  for (const [d, t] of dayTotals) if (!spreadDays.has(d) && (!busiest || t > busiest[1])) busiest = [d, t];
  const labelled = (m) => sortedObj(new Map([...m.entries()].map(([k, v]) => [PROVIDER_LABEL[k], v])), Math.round);

  const monthly = [];
  for (let i = 1; i <= 12; i++) {
    const month = `${year}-${String(i).padStart(2, '0')}`;
    const byProv = new Map();
    for (const [d, m] of daily) if (d.startsWith(month)) for (const [k, v] of m) bump(byProv, k, v);
    monthly.push({
      month,
      total_tokens: Math.round(sumMap(byProv)),
      by_provider: labelled(byProv),
      active_days: [...allDays].filter((d) => d.startsWith(month)).length,
    });
  }
  const peakMonth = monthly.reduce((a, b) => (b.total_tokens > a.total_tokens ? b : a), monthly[0]);
  let peakTokHour = 0;
  for (let h = 1; h < 24; h++) if (hourTok[h] > hourTok[peakTokHour]) peakTokHour = h;
  const wallHours = activeHours([...recTs, ...(t3?.activityTs ?? []), ...promptTs]);

  // ---- longest single session (most model responses in one session/thread)
  let longestSession = null;
  for (const [key, ts] of sessionTs) {
    if (longestSession && ts.length <= longestSession.messages) continue;
    ts.sort((a, b) => a - b);
    longestSession = {
      messages: ts.length,
      duration_hours: r1((ts[ts.length - 1] - ts[0]) / 3.6e6),
      active_hours: r1(activeHours(ts, 1800)),
      date: localDay(ts[0]),
      provider: PROVIDER_LABEL[key.split('|')[0]],
      basis: 'model responses (API calls) recorded in one session; active_hours counts gaps under 30 minutes',
    };
  }

  // ---- new analytics
  const eras = buildEras(year, monthModel, monthEstimated, modelProvider);

  const workspaceSignals = { science: 0, saas: 0, workspaces: 0 };
  {
    const names = new Set();
    for (const r of t3?.projRoots ?? []) names.add(`${r.title} ${basename(r.root)}`);
    for (const r of records) {
      if (r.proj?.cwd) names.add(basename(r.proj.cwd));
      else if (r.proj?.name) names.add(r.proj.name);
    }
    for (const n of names) {
      const hit = domainHits(n);
      workspaceSignals.workspaces++;
      if (hit.science) workspaceSignals.science++;
      if (hit.saas) workspaceSignals.saas++;
    }
  }
  const metrics = {
    prompts: audit.prompts_audited,
    medianPromptChars: prompts.median_prompt_chars,
    toolCalls,
    subagents,
    steeringPrompts: audit.ratios.steering_prompts,
    impatientPrompts: audit.frustration.prompts_with_why_fix_or_still,
    politePrompts: audit.politeness.prompts_with_please_or_thanks,
    pleasePrompts: audit.politeness.prompts_with_please,
    swearPrompts: audit.swears.prompts_with_any,
    sciencePrompts: audit.domain_signals.science_systems.prompts + workspaceSignals.science,
    saasPrompts: audit.domain_signals.saas_product.prompts + workspaceSignals.saas,
    modelsTried: modelList.length,
    providerShares: topProviders.map((p) => p.total_tokens),
    totalTokens: grand,
    longestSessionTurns: longestSession?.messages ?? 0,
    longestSessionHours: longestSession?.active_hours ?? 0,
    longestStreakDays: streak.days,
  };
  audit.domain_signals.workspace_names = {
    workspaces_checked: workspaceSignals.workspaces,
    science_systems: workspaceSignals.science,
    saas_product: workspaceSignals.saas,
    note: 'workspace names are matched in memory against the same vocabularies; only these counts are kept',
  };
  const compass = buildCompass(metrics);
  const values = buildValues(metrics, compass);
  const odds = survivalOdds(metrics);

  // ---- reflexes, swear jar, year heatmap
  reflexes.actions_per_prompt = prompts.total_human_prompts ? r1(toolCalls / prompts.total_human_prompts) : 0;
  reflexes.definitions.actions_per_prompt = 'tool calls run by agents divided by human prompts';
  const sw = audit.swears;
  const swearJar = {
    total_occurrences: sw.total_occurrences,
    prompts_with_swears: sw.prompts_with_swears,
    swear_rate_pct: sw.swear_rate_pct,
    one_every_n_prompts: sw.one_every_n_prompts,
    top_word: sw.top_word,
    top_strong_word: sw.top_strong_word,
    by_lang: sw.by_lang,
    languages_checked: sw.languages_checked,
    words_checked: sw.words_checked,
    status: audit.verdict.status,
    note: 'words come from a fixed list; full detail in prompt_audit.swears',
  };
  const tokenBasis = grand > 0;
  const heatmap = buildHeatmap(year, tokenBasis ? dayTotals : promptsByDay, allDays, {
    basis: tokenBasis ? 'tokens' : 'prompts',
    peakDay: tokenBasis ? (busiest?.[0] ?? null) : (prompts.busiest_prompt_day?.date ?? null),
    streak,
    lastDay: period.endDay,
  });

  const night2206 = prompts.after_22_or_before_6_pct;
  const peakChaos = {
    busiest_token_day: busiest
      ? (() => {
          const [date, t] = busiest;
          const top = [...dayModel.get(date).entries()].sort((a, b) => b[1] - a[1])[0];
          return {
            date,
            tokens: Math.round(t),
            pct_of_year: pct(t, grand),
            top_model: top[0],
            top_model_display: prettyModel(top[0]),
            top_model_share_pct: pct(top[1], t, 1),
            by_provider: labelled(daily.get(date)),
            human_prompts: promptsByDay.get(date) ?? 0,
          };
        })()
      : null,
    busiest_prompt_day: prompts.busiest_prompt_day,
    longest_streak: streak,
    longest_session: longestSession,
    hourly_prompts_local: prompts.hourly_local,
    peak_hour_local: prompts.peak_hour_local,
    peak_hour_prompts: prompts.peak_hour_prompts,
    night_owl_pct_22_06: night2206,
    night_owl_pct_00_05: prompts.night_owl_pct_00_05,
    note: 'Days whose tokens were spread from a yearly aggregate are excluded from the busiest-day ranking.',
  };

  // ---- classic archetype (highest of five 0-100 scores)
  const threadsTotal = t3s?.threads_total ?? 0;
  const subThreadShare = threadsTotal ? t3s.threads_subagent / threadsTotal : 0;
  const over1pct = modelList.filter((m) => m.share_pct >= 1).length;
  const scores = {
    'THE ORCHESTRATOR': r1(Math.min(subagents / 500, 1) * 40 + Math.min(accounts / 5, 1) * 30 + Math.min(subThreadShare / 0.5, 1) * 30),
    'THE CACHE WHISPERER': r1(Math.min(Math.max(cacheHit - 0.8, 0) / 0.18, 1) * 100),
    'THE NIGHT OWL': r1(Math.min(prompts.night_owl_pct_00_05 / 15, 1) * 100),
    'THE POLYGLOT': r1(Math.min(over1pct / 8, 1) * 60 + Math.min(accounts / 5, 1) * 40),
    'THE MARATHONER': r1(Math.min(streak.days / 60, 1) * 50 + Math.min(allDays.size / 250, 1) * 50),
  };
  const archetypeName = Object.entries(scores).sort((a, b) => b[1] - a[1])[0][0];
  const TAGLINES = {
    'THE ORCHESTRATOR': "You don't prompt. You conduct.",
    'THE CACHE WHISPERER': 'You never pay for the same token twice.',
    'THE NIGHT OWL': 'The best commits happen after midnight.',
    'THE POLYGLOT': 'Every model gets a turn.',
    'THE MARATHONER': 'Day after day after day.',
  };

  // ---- estimate range (Claude days reconstructed from daily aggregates)
  const est = claude?.estimate ?? null;
  const estRange = est
    ? { low: Math.round(grand - est.mid + est.low), high: Math.round(grand - est.mid + est.high) }
    : { low: grand, high: grand };

  const sortedDays = [...allDays].sort();
  const words = totals.output * 0.75;
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    meta: {
      title: `LLM Wrapped ${year}`,
      year,
      generated_at: new Date(now).toISOString(),
      period_start: period.startDay,
      period_end: period.endDay,
      first_activity: sortedDays[0] ?? null,
      last_activity: sortedDays[sortedDays.length - 1] ?? null,
      tool: 'llm-wrapped',
      tool_version: TOOL_VERSION,
      time_basis: 'local time of the machine that ran the CLI',
    },
    headline: {
      total_tokens: grand,
      total_tokens_human: humanTokens(grand),
      non_cached_input_plus_output: totals.non_cached_input_plus_output,
      input_tokens: totals.input,
      cache_read_tokens: totals.cache_read,
      cache_create_tokens: totals.cache_create,
      output_tokens: totals.output,
      cache_hit_rate_pct: pct(cacheHit, 1),
      estimated_share_of_total_pct: pct(estTokens, grand, 1),
      total_tokens_range: estRange,
      est_api_cost_usd: r2(totalCost),
      providers: topProviders.length,
      accounts,
      models_used: modelList.length,
      sessions: Object.values(providersMerged).reduce((a, p) => a + p.sessions, 0),
      active_days: allDays.size,
      days_in_period: daysInPeriod,
      longest_streak_days: streak.days,
      human_prompts: prompts.total_human_prompts,
      t3_runs: t3s?.runs_total ?? 0,
      subagents_spawned: subagents,
      tool_calls: toolCalls,
      archetype: archetypeName,
    },
    providers_merged: providersMerged,
    top_providers: topProviders,
    models: modelList,
    top_models: modelList.slice(0, 5),
    top_models_by_cost: byCost.slice(0, 5).map((m) => ({ model: m.model, display_name: m.display_name, cost_usd: m.cost_usd })),
    eras,
    compass,
    values,
    peak_chaos: peakChaos,
    heatmap,
    reflexes,
    swear_jar: swearJar,
    survival_odds: odds,
    t3_code: t3s,
    time: {
      active_days: allDays.size,
      days_in_period: daysInPeriod,
      active_day_pct: pct(allDays.size, daysInPeriod, 1),
      longest_streak: streak,
      busiest_day_by_tokens: peakChaos.busiest_token_day,
      busiest_day_by_prompts: prompts.busiest_prompt_day,
      peak_hour_prompts_local: prompts.peak_hour_local,
      hourly_prompts_local: prompts.hourly_local,
      peak_hour_tokens_local: peakTokHour,
      hourly_tokens_local: hourTok.map(Math.round),
      hourly_tokens_note: 'timestamped records only',
      monthly,
      peak_month: peakMonth.month,
      active_wall_clock_hours: r1(wallHours),
      agent_run_hours_t3: t3s?.agent_run_hours ?? 0,
      daily_tokens: Object.fromEntries([...dayTotals.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, t]) => [d, Math.round(t)])),
    },
    prompts,
    prompt_audit: audit,
    cost: {
      est_api_cost_usd: r2(totalCost),
      by_provider: Object.fromEntries(topProviders.map((p) => [p.label, p.cost_usd])),
      by_model: Object.fromEntries(byCost.map((m) => [m.model, m.cost_usd])),
      opencode_actual_billed_usd: opencode ? r2(opencode.billedCostUsd) : null,
      pricing_snapshot: pricing.snapshotDate,
      note: 'List-price API equivalent of the tokens above (base tier). Not an invoice.',
    },
    fun: {
      novels_100k_tokens_all: Math.round(grand / 100_000),
      war_and_peace_750k_tokens_all: Math.round(grand / 750_000),
      novels_100k_tokens_non_cached: Math.round(totals.non_cached_input_plus_output / 100_000),
      war_and_peace_non_cached: Math.round(totals.non_cached_input_plus_output / 750_000),
      novels_written_by_ai_output_only: Math.round(totals.output / 100_000),
      war_and_peace_written_by_ai_output_only: Math.round(totals.output / 750_000),
      output_words_est: Math.trunc(words),
      human_reading_years_for_output_at_250wpm: r2(words / 250 / 60 / 24 / 365),
      tokens_per_active_day: Math.trunc(grand / Math.max(allDays.size, 1)),
      tokens_per_human_prompt: Math.trunc(grand / Math.max(prompts.total_human_prompts, 1)),
      tokens_per_second_all_year: r1(grand / (daysInPeriod * 86400)),
      cost_per_active_day_usd: r2(totalCost / Math.max(allDays.size, 1)),
      cached_tokens_per_fresh_token: r1(totals.cache_read / Math.max(totals.non_cached_input_plus_output, 1)),
    },
    archetype: {
      name: archetypeName,
      scores,
      tagline: TAGLINES[archetypeName],
      evidence: {
        providers_used: topProviders.length,
        accounts_used: accounts,
        subagents_spawned: subagents,
        subagent_thread_share_pct: r1(subThreadShare * 100),
        cache_hit_rate_pct: pct(cacheHit, 1),
        night_owl_pct: prompts.night_owl_pct_00_05,
        models_over_1pct_share: over1pct,
        longest_streak_days: streak.days,
        active_days: allDays.size,
      },
      rule: 'highest of five 0-100 scores computed from the evidence fields',
    },
    privacy: {
      bytes_uploaded: 0,
      network_requests: 0,
      mode: 'read-only',
      files_read: guard.audit.filesRead,
      megabytes_scanned: Math.round(guard.audit.bytesRead / 1e6),
      databases_opened_read_only: guard.audit.dbsOpened,
      blocked_by_allowlist: guard.audit.blocked,
      never_opened: ['.credentials.json', 'auth.json', 'tokens', 'secrets', '.env', 'keys'],
      payload_contains: { prompt_text: false, file_paths: false, project_names: !!options.includeProjects, profile_names: false },
      profiles: 'every account/profile is merged into its provider; profile names are never written',
    },
    provenance: {
      token_definition:
        'total = input (non-cached) + cache_read + cache_create + output. Input counts that include cached tokens are split so nothing is counted twice. Output includes reasoning tokens.',
      sources: {
        claude: claude
          ? 'Claude Code transcripts (deduplicated on messageId:requestId), T3 Code usage scan cache when present, and stats-cache.json for days no transcript covers'
          : null,
        codex: codex ? 'Codex CLI session files, deduplicated by response_id' : null,
        opencode: opencode ? 'OpenCode SQLite store (per-message tokens)' : null,
        gemini: gemini ? 'Gemini CLI chat sessions (best effort)' : null,
        grok: grok ? 'Grok usage.json session ledgers and prompt_history.jsonl (counts only)' : null,
        pi: pi ? 'Pi session transcripts (per-message usage, list-priced like every other source)' : null,
        t3: t3 ? 'T3 Code SQLite store: runs, sub-agents, tool calls, human prompts, and tokens for providers without their own token log' : null,
      },
      claude_estimate: est
        ? {
            what: 'Claude days covered only by stats-cache.json. That file repeats usage once per content block, so its tokens are scaled by a dedup factor measured on the days where exact records also exist.',
            exact_records_from_utc_day: est.largest.cutover_utc,
            dedup_factor: Math.round(est.largest.factor * 1e4) / 1e4,
            dedup_factor_p10: Math.round(est.largest.factor_p10 * 1e4) / 1e4,
            dedup_factor_p90: Math.round(est.largest.factor_p90 * 1e4) / 1e4,
            dedup_factor_measured: est.largest.factor_measured,
            overlap_days: est.largest.overlap_days,
            estimated_tokens: Math.round(est.mid),
            stats_cache_face_value_tokens: Math.round(est.raw),
          }
        : null,
      validation: {
        claude: claude?.validation ?? null,
        codex: codex ? { files_scanned: codex.filesScanned, duplicate_responses_skipped: codex.dupResponses } : null,
      },
      rate_fallbacks: pricing.fallbacks,
      prompts:
        'Human prompts = T3 user messages created by the user + Claude CLI history + Codex CLI user messages + Gemini CLI user messages + Grok prompt history, deduplicated on identical text (60 s across stores, 20 s within a store). Counts only.',
      cost: 'Bundled list-price snapshot, base tier only. A list-price equivalent, not money spent.',
    },
  };

  // ---- opt-in project names
  if (options.includeProjects) {
    const nameOf = projectNamer(guard.home, t3?.projRoots ?? []);
    const pj = new Map();
    for (const r of records) bump(sub(pj, nameOf(r.proj), () => new Map()), r.provider, total4(r));
    const ranked = [...pj.entries()].map(([project, m]) => [project, m, sumMap(m)]).sort((a, b) => b[2] - a[2]);
    const attributed = ranked.reduce((a, x) => a + x[2], 0);
    payload.top_projects_by_tokens = ranked.slice(0, 15).map(([project, m, t]) => ({
      project,
      total_tokens: Math.round(t),
      by_provider: labelled(m),
      t3_runs: t3?.runsByProject.get(project) ?? 0,
    }));
    payload.project_attribution = {
      attributed_tokens: Math.round(attributed),
      attributed_pct: pct(attributed, grand, 1),
      note: 'Only timestamped records carry a working directory; estimated days cannot be attributed to a project.',
    };
  }
  if (options.agent) payload.agent = options.agent;

  // ---- cards 6-8 and 10: weekly clock, word economy, real-world units, awards (all derived from the payload above)
  const rhythm = computeRhythmFromPayload(payload);
  const economy = computeEconomyAndUnits(payload);
  payload.rhythm = rhythm;
  payload.word_economy = economy.word_economy;
  payload.real_world_units = economy.real_world_units;
  payload.awards = computeAwards(payload, { rhythm, economy });

  // ---- last line of defence: the payload must never contain the home directory path
  const json = JSON.stringify(payload);
  if (json.includes(guard.home)) throw new Error('privacy self-check failed: a local path reached the payload');

  return { payload, audit: guard.audit, sources: { claude: claude?.profiles ?? 0, codex: !!codex, t3: !!t3, opencode: !!opencode, gemini: !!gemini, grok: !!grok, pi: !!pi } };
}

export { buildRoastPrompt, sanitizeAgentRoast } from './roast.mjs';
export { encodeHash, decodeHash, packShare, unpackShare, shareUrl, cleanHandle } from './hash.mjs';
export { foldProvider, buildHeatmap, computeRhythmFromPayload, computeEconomyAndUnits, computeAwards };
