// Claude Code adapter. Auto-discovers ~/.claude and every ~/.claude_* / ~/.claude-* profile and
// returns them as ONE provider ("Claude"). Profile directory names never leave this module.
//
// Three sources per profile, combined so that no day is counted twice:
//   1. projects/**/*.jsonl      raw transcripts (exact, but Claude Code deletes old ones)
//   2. T3 Code usage-scan-cache the same records, kept after the transcripts are gone
//   3. stats-cache.json         per-day aggregates going back further. It sums usage over every
//                               JSONL line, and Claude Code writes one line per content block with
//                               the full usage repeated, so it OVERCOUNTS. Days only it covers are
//                               scaled by a dedup factor measured where sources 1+2 overlap it.
import { join, sep } from 'node:path';
import { forEachLineWith } from '../fsguard.mjs';
import { utcDay, localDay, addDays, parseIso, normModel } from '../util.mjs';

/** Used only when stats-cache.json exists but no overlap window is available to measure the factor. */
export const DEFAULT_DEDUP_FACTOR = 0.45;
const COVERED_RATIO = 0.2; // a stats-cache day counts as covered by records at >= 20% of its raw tokens
const MIN_OVERLAP_TOKENS = 5_000_000;

const total4 = (r) => r.inp + r.cr + r.cw + r.out;

/**
 * Union of scan-cache and raw transcript records for one profile, deduplicated on
 * `messageId:requestId`. Claude Code writes one transcript line per content block, each repeating the
 * usage, and an early line can carry a provisional output_tokens that a later line raises, so the
 * record keeps the largest value seen for each field (independent of the order files are walked in).
 */
export function collectRecords(guard, root, scan) {
  const projects = join(root, 'projects');
  const recs = new Map();
  const stats = { cache_records: 0, dup_in_cache: 0, raw_only_records: 0, in_both: 0, mismatch: 0 };

  if (scan?.files) {
    const prefix = projects + sep;
    for (const [path, f] of Object.entries(scan.files)) {
      if (!path.startsWith(prefix) || !Array.isArray(f?.r)) continue;
      const pdir = path.slice(prefix.length).split(sep)[0];
      const sub = path.includes(`${sep}subagents${sep}`);
      for (const r of f.r) {
        const key = r[8] || `nokey:${r[0]}:${r[3]}:${r[6]}`;
        if (recs.has(key)) {
          stats.dup_in_cache++;
          continue;
        }
        recs.set(key, {
          ts: r[0],
          model: scan.models[r[1]],
          session: scan.sessions[r[2]],
          inp: r[3] || 0,
          cr: r[4] || 0,
          cw: r[5] || 0,
          out: r[6] || 0,
          cw1h: (r.length > 13 && r[13]) || 0,
          pdir,
          cwd: null,
          sub,
        });
        stats.cache_records++;
      }
    }
  }

  const rawSeen = new Set();
  for (const path of guard.walk(projects)) {
    const buf = guard.readFile(path, 'claude');
    if (!buf) continue;
    const pdir = path.slice(projects.length + 1).split(sep)[0];
    const sub = path.includes(`${sep}subagents${sep}`);
    forEachLineWith(buf, '"usage"', (line) => {
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        return;
      }
      const m = o.message;
      if (o.type !== 'assistant' || !m || typeof m !== 'object') return;
      const u = m.usage;
      if (!u || !m.model || m.model === '<synthetic>') return;
      const key = `${m.id}:${o.requestId}`;
      const rec = {
        ts: parseIso(o.timestamp),
        model: m.model,
        session: o.sessionId,
        inp: u.input_tokens || 0,
        cr: u.cache_read_input_tokens || 0,
        cw: u.cache_creation_input_tokens || 0,
        out: u.output_tokens || 0,
        cw1h: u.cache_creation?.ephemeral_1h_input_tokens || 0,
        pdir,
        cwd: typeof o.cwd === 'string' ? o.cwd : null,
        sub,
      };
      const old = recs.get(key);
      if (!old) {
        recs.set(key, rec);
        rawSeen.add(key);
        stats.raw_only_records++;
        return;
      }
      if (!rawSeen.has(key)) {
        // first transcript line for a record the scan cache already holds
        rawSeen.add(key);
        if (old.inp !== rec.inp || old.cr !== rec.cr || old.cw !== rec.cw || old.out !== rec.out) stats.mismatch++;
        stats.in_both++;
      }
      old.inp = Math.max(old.inp, rec.inp);
      old.cr = Math.max(old.cr, rec.cr);
      old.cw = Math.max(old.cw, rec.cw);
      old.out = Math.max(old.out, rec.out);
      old.cw1h = Math.max(old.cw1h, rec.cw1h);
      old.cwd ??= rec.cwd;
    });
  }
  return { recs: [...recs.values()], stats };
}

/**
 * First UTC day from which timestamped records continuously cover the stats-cache:
 * the day after the latest stats-cache day that has tokens but (almost) no records.
 */
export function detectCutover(dailyRaw, recordDaily, lastStatsDay) {
  let lastUncovered = null;
  for (const [day, raw] of dailyRaw) {
    if (raw <= 0 || day > lastStatsDay) continue;
    const covered = (recordDaily.get(day) ?? 0) >= raw * COVERED_RATIO;
    if (!covered && (lastUncovered === null || day > lastUncovered)) lastUncovered = day;
  }
  return lastUncovered === null ? null : addDays(lastUncovered, 1);
}

/** i-th decile of a sorted sample ("exclusive" method, the textbook (n+1)p rule). */
function decile(sorted, i) {
  const m = sorted.length;
  const j = Math.min(Math.max(Math.floor((i * (m + 1)) / 10), 1), m - 1);
  const delta = i * (m + 1) - j * 10;
  return (sorted[j - 1] * (10 - delta) + sorted[j] * delta) / 10;
}

/**
 * Turn stats-cache.json into per-(day, model) ESTIMATES for the days timestamped records do not cover.
 * Returns { estimates, recs (records kept), info }.
 */
export function applyStatsCache(sc, recs, period) {
  const year = String(period.year);
  const lastStatsDay = sc.lastComputedDate ?? '';
  const dmt = Array.isArray(sc.dailyModelTokens) ? sc.dailyModelTokens : [];
  const activity = Array.isArray(sc.dailyActivity) ? sc.dailyActivity : [];
  const modelUsage = sc.modelUsage && typeof sc.modelUsage === 'object' ? sc.modelUsage : {};

  const dailyRaw = new Map();
  const dailyRawModel = new Map(); // day -> Map(model -> tokens)
  for (const d of dmt) {
    const per = new Map(Object.entries(d.tokensByModel ?? {}));
    dailyRawModel.set(d.date, per);
    let t = 0;
    for (const v of per.values()) t += v;
    dailyRaw.set(d.date, t);
  }
  const recordDaily = new Map();
  for (const r of recs) {
    const day = utcDay(r.ts);
    recordDaily.set(day, (recordDaily.get(day) ?? 0) + total4(r));
  }

  // --- where do exact records take over from the stats-cache?
  const firstDmt = dmt.length ? dmt.reduce((a, d) => (d.date < a ? d.date : a), dmt[0].date) : null;
  let cutover = detectCutover(dailyRaw, recordDaily, lastStatsDay);
  if (cutover === null) {
    // every stats-cache day with per-day tokens is covered by records; days before those are not
    const hasEarly = activity.some((d) => firstDmt === null || d.date < firstDmt);
    cutover = hasEarly ? (firstDmt ?? addDays(lastStatsDay, 1)) : null;
  }
  if (cutover === null) return { estimates: [], recs, info: null, statsDays: new Set() };

  const kept = recs.filter((r) => utcDay(r.ts) >= cutover);
  const dropped = recs.length - kept.length;

  // --- dedup factor = deduplicated record tokens / stats-cache tokens on the overlap window
  const overlapDays = [...dailyRaw.keys()].filter((d) => d >= cutover && d <= lastStatsDay);
  const rawOverlap = overlapDays.reduce((a, d) => a + dailyRaw.get(d), 0);
  const dedupOverlap = overlapDays.reduce((a, d) => a + (recordDaily.get(d) ?? 0), 0);
  const measured = rawOverlap >= MIN_OVERLAP_TOKENS && dedupOverlap > 0;
  const f = measured ? dedupOverlap / rawOverlap : DEFAULT_DEDUP_FACTOR;
  const ratios = overlapDays
    .filter((d) => dailyRaw.get(d) > 1_000_000)
    .map((d) => (recordDaily.get(d) ?? 0) / dailyRaw.get(d))
    .sort((a, b) => a - b);
  const fLow = measured && ratios.length >= 5 ? decile(ratios, 1) : f * 0.85;
  const fHigh = measured && ratios.length >= 5 ? decile(ratios, 9) : f * 1.15;

  // per-model token-class mix of the overlap window, from exact records
  const overlapMix = new Map();
  for (const r of kept) {
    if (utcDay(r.ts) > lastStatsDay) continue;
    const c = overlapMix.get(r.model) ?? { input: 0, cache_read: 0, cache_create: 0, output: 0 };
    c.input += r.inp;
    c.cache_read += r.cr;
    c.cache_create += r.cw;
    c.output += r.out;
    overlapMix.set(r.model, c);
  }

  // days before per-day tokens exist: only message counts are known
  const early = activity.filter((d) => firstDmt === null || d.date < firstDmt);
  const earlyMsgsAll = early.reduce((a, d) => a + (d.messageCount || 0), 0);
  const earlyInYear = early.filter((d) => d.date.startsWith(year) && d.date < cutover);
  const earlyMsgsYear = earlyInYear.reduce((a, d) => a + (d.messageCount || 0), 0);

  const estimates = [];
  let rawBeforeCutover = 0;
  const KEYS = ['input', 'cache_read', 'cache_create', 'output'];
  for (const [model, u] of Object.entries(modelUsage)) {
    const raw4 = {
      input: u.inputTokens || 0,
      cache_read: u.cacheReadInputTokens || 0,
      cache_create: u.cacheCreationInputTokens || 0,
      output: u.outputTokens || 0,
    };
    const rawTotal = KEYS.reduce((a, k) => a + raw4[k], 0);
    if (rawTotal <= 0) continue;
    let datedAll = 0;
    let datedAfter = 0;
    const datedInYear = []; // [day, tokens] before the cutover, inside the year
    for (const [day, per] of dailyRawModel) {
      const t = per.get(model) ?? 0;
      if (!t) continue;
      datedAll += t;
      if (day >= cutover) datedAfter += t;
      else if (day.startsWith(year)) datedInYear.push([day, t]);
    }
    const undatedAll = Math.max(rawTotal - datedAll, 0);
    const undated = earlyMsgsAll > 0 ? (undatedAll * earlyMsgsYear) / earlyMsgsAll : 0;
    const datedSum = datedInYear.reduce((a, [, t]) => a + t, 0);
    const rawA = datedSum + undated;
    if (rawA <= 0) continue;

    // class mix of the estimated part = all-time mix minus the overlap window's (exact) mix
    let mix;
    const dd = overlapMix.get(model);
    const ddTotal = dd ? KEYS.reduce((a, k) => a + dd[k], 0) : 0;
    if (datedAfter > 0 && ddTotal > 0) {
      const scale = datedAfter / ddTotal;
      mix = Object.fromEntries(KEYS.map((k) => [k, Math.max(raw4[k] - dd[k] * scale, 0)]));
    } else {
      mix = raw4;
    }
    const mixTotal = KEYS.reduce((a, k) => a + mix[k], 0) || 1;
    const push = (day, tokens, spread) => {
      const t = tokens * f;
      estimates.push({
        day,
        model,
        inp: (t * mix.input) / mixTotal,
        cr: (t * mix.cache_read) / mixTotal,
        cw: (t * mix.cache_create) / mixTotal,
        out: (t * mix.output) / mixTotal,
        spread,
      });
    };
    for (const [day, t] of datedInYear) push(day, t, false);
    if (undated > 0) {
      for (const d of earlyInYear) {
        if (d.messageCount > 0) push(d.date, (undated * d.messageCount) / earlyMsgsYear, true);
      }
    }
    rawBeforeCutover += rawA;
  }

  const statsDays = new Set(activity.map((d) => d.date).filter((d) => d.startsWith(year) && d <= period.endDay));
  const toolCalls = activity
    .filter((d) => d.date.startsWith(year))
    .reduce((a, d) => a + (d.toolCallCount || 0), 0);
  const firstInYear = typeof sc.firstSessionDate === 'string' && sc.firstSessionDate.startsWith(year);
  const sessionsBase = firstInYear
    ? sc.totalSessions || 0
    : activity.filter((d) => d.date.startsWith(year)).reduce((a, d) => a + (d.sessionCount || 0), 0);
  const before = new Set();
  const after = new Set();
  for (const r of kept) (utcDay(r.ts) > lastStatsDay ? after : before).add(r.session);
  let newSessions = 0;
  for (const s of after) if (!before.has(s)) newSessions++;

  return {
    estimates,
    recs: kept,
    statsDays,
    info: {
      cutover_utc: cutover,
      last_stats_day: lastStatsDay,
      factor: f,
      factor_p10: fLow,
      factor_p90: fHigh,
      factor_measured: measured,
      overlap_days: overlapDays.length,
      raw_before_cutover: rawBeforeCutover,
      records_dropped_before_cutover: dropped,
      sessions: sessionsBase + newSessions,
      tool_calls: toolCalls,
    },
  };
}

function readHistory(guard, root, period) {
  const out = [];
  const buf = guard.readFile(join(root, 'history.jsonl'), 'claude');
  if (!buf) return out;
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (period.has(o.timestamp) && typeof o.display === 'string') {
      out.push({ ts: o.timestamp, text: o.display, src: 'claude_cli', session: o.sessionId ? `claude:${o.sessionId}` : null });
    }
  }
  return out;
}

/**
 * @returns {null | { profiles, records, estimates, sessions, statsDays, toolCalls, subagentSessions, prompts, estimate, validation }}
 */
export function readClaude(guard, period, scan = null) {
  const roots = guard.claudeRoots();
  if (!roots.length) return null;
  const out = {
    profiles: 0,
    records: [],
    estimates: [],
    sessions: 0,
    statsDays: new Set(),
    toolCalls: 0,
    subagentSessions: 0,
    prompts: [],
    estimate: null,
    validation: { cache_records: 0, raw_only_records: 0, in_both: 0, mismatch: 0, dup_in_cache: 0 },
  };
  for (const root of roots) {
    const { recs: all, stats } = collectRecords(guard, root, scan);
    let recs = all.filter((r) => period.has(r.ts));
    const prompts = readHistory(guard, root, period);
    const sc = guard.readJson(join(root, 'stats-cache.json'), 'claude');
    let sessions = null;
    if (sc) {
      const res = applyStatsCache(sc, recs, period);
      recs = res.recs;
      for (const d of res.statsDays) out.statsDays.add(d);
      if (res.info) {
        out.estimates.push(...res.estimates);
        sessions = res.info.sessions;
        out.toolCalls += res.info.tool_calls;
        // several profiles with a stats-cache: sum the token bounds, describe the largest one
        const e = (out.estimate ??= { raw: 0, mid: 0, low: 0, high: 0, largest: null });
        e.raw += res.info.raw_before_cutover;
        e.mid += res.info.raw_before_cutover * res.info.factor;
        e.low += res.info.raw_before_cutover * res.info.factor_p10;
        e.high += res.info.raw_before_cutover * res.info.factor_p90;
        if (!e.largest || res.info.raw_before_cutover > e.largest.raw_before_cutover) e.largest = res.info;
      }
    }
    if (sessions === null) sessions = new Set(recs.map((r) => r.session)).size;
    if (!recs.length && !prompts.length && !sc) continue;
    out.profiles++;
    out.sessions += sessions;
    out.subagentSessions += new Set(recs.filter((r) => r.sub).map((r) => r.session + r.pdir)).size;
    for (const r of recs) {
      out.records.push({
        ts: r.ts,
        provider: 'claude',
        model: normModel(r.model),
        rawModel: r.model,
        inp: r.inp,
        cr: r.cr,
        cw: r.cw,
        out: r.out,
        cw1h: r.cw1h,
        session: r.session,
        day: localDay(r.ts),
        proj: { claudeDir: r.pdir, cwd: r.cwd },
      });
    }
    out.prompts.push(...prompts);
    for (const k of Object.keys(out.validation)) out.validation[k] += stats[k] ?? 0;
  }
  return out.profiles ? out : null;
}
