// GENERATED from src/eras.mjs by scripts/sync-web.mjs. Do not edit: change the source and re-run.
// "Model Eras": month-by-month token mix across the top models (ready for a streamgraph / stacked
// ribbon) plus auto-named era chapters derived from each month's dominant model.
import { prettyModel, shortModel } from './util.js';

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const TOP_MODELS = 6;
const MAX_CHAPTERS = 4;
const MIN_CHAPTER_SHARE = 0.03; // a chapter needs at least 3% of the year's tokens to stand alone
const MULTI_TOP_SHARE = 0.45; // "multi-engine" month: no model above 45% ...
const MULTI_MIN_SHARE = 0.12; // ... and at least three models above 12%
const MULTI = '__multi__';

function ranked(byModel) {
  return [...byModel.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

function classify(byModel) {
  const list = ranked(byModel);
  const total = list.reduce((a, [, t]) => a + t, 0);
  if (total <= 0) return { key: null, model: null, share: 0, total: 0 };
  const [model, top] = list[0];
  const share = top / total;
  const strong = list.filter(([, t]) => t / total >= MULTI_MIN_SHARE).length;
  return { key: share < MULTI_TOP_SHARE && strong >= 3 ? MULTI : model, model, share, total };
}

function mergeInto(target, source) {
  for (const [m, t] of source.byModel) target.byModel.set(m, (target.byModel.get(m) ?? 0) + t);
  target.start = Math.min(target.start, source.start);
  target.end = Math.max(target.end, source.end);
  Object.assign(target, classify(target.byModel));
}

/** Consecutive months with the same dominant model form a chapter; small chapters fold into neighbours. */
export function detectChapters(months) {
  let runs = [];
  months.forEach((m, i) => {
    if (m.total <= 0) return;
    const c = classify(m.byModel);
    const prev = runs[runs.length - 1];
    if (prev && prev.key === c.key) mergeInto(prev, { byModel: m.byModel, start: i, end: i });
    else runs.push({ ...c, byModel: new Map(m.byModel), start: i, end: i });
  });
  const yearTotal = runs.reduce((a, r) => a + r.total, 0);

  const coalesce = () => {
    const out = [];
    for (const r of runs) {
      const prev = out[out.length - 1];
      if (prev && prev.key === r.key) mergeInto(prev, r);
      else out.push(r);
    }
    runs = out;
  };
  while (runs.length > 1) {
    let smallest = 0;
    for (let i = 1; i < runs.length; i++) if (runs[i].total < runs[smallest].total) smallest = i;
    if (runs.length <= MAX_CHAPTERS && runs[smallest].total >= yearTotal * MIN_CHAPTER_SHARE) break;
    const left = runs[smallest - 1];
    const right = runs[smallest + 1];
    const target = !right || (left && left.total >= right.total) ? left : right;
    mergeInto(target, runs[smallest]);
    runs.splice(smallest, 1);
    coalesce();
  }

  return runs.map((r) => {
    const label = r.start === r.end ? MONTH_NAMES[r.start] : `${MONTH_NAMES[r.start]}–${MONTH_NAMES[r.end]}`;
    const short = shortModel(r.model);
    const title = r.key === MULTI ? 'Multi-Engine Era' : `${short} Era`;
    return {
      start_month: months[r.start].month,
      end_month: months[r.end].month,
      label,
      title,
      name: `${label} · ${title}`,
      kind: r.key === MULTI ? 'multi-engine' : 'single-model',
      dominant_model: r.model,
      dominant_model_display: prettyModel(r.model),
      dominant_share_pct: Math.round(r.share * 1000) / 10,
      total_tokens: Math.round(r.total),
      share_of_year_pct: yearTotal ? Math.round((r.total / yearTotal) * 1000) / 10 : 0,
    };
  });
}

/**
 * @param {Map<string, Map<string, number>>} monthModel  'YYYY-MM' -> model -> tokens
 * @param {Map<string, number>} monthEstimated           'YYYY-MM' -> tokens that are estimates
 * @param {Map<string, string>} modelProvider            model -> merged provider label
 */
export function buildEras(year, monthModel, monthEstimated = new Map(), modelProvider = new Map()) {
  const totals = new Map();
  for (const per of monthModel.values()) for (const [m, t] of per) totals.set(m, (totals.get(m) ?? 0) + t);
  const top = ranked(totals).slice(0, TOP_MODELS).map(([m]) => m);
  const topSet = new Set(top);

  const months = MONTH_NAMES.map((name, i) => {
    const month = `${year}-${String(i + 1).padStart(2, '0')}`;
    const byModel = monthModel.get(month) ?? new Map();
    const c = classify(byModel);
    const by_model = Object.fromEntries(top.map((m) => [m, Math.round(byModel.get(m) ?? 0)]));
    let other = 0;
    for (const [m, t] of byModel) if (!topSet.has(m)) other += t;
    by_model.Other = Math.round(other);
    const total = Math.round(c.total);
    return {
      month,
      label: name,
      total_tokens: total,
      by_model,
      share_pct: Object.fromEntries(Object.entries(by_model).map(([m, t]) => [m, total ? Math.round((t / total) * 1000) / 10 : 0])),
      dominant_model: c.model,
      dominant_model_display: c.model ? prettyModel(c.model) : null,
      dominant_share_pct: Math.round(c.share * 1000) / 10,
      estimated_pct: total ? Math.round(((monthEstimated.get(month) ?? 0) / c.total) * 1000) / 10 : 0,
      byModel, // internal, removed below
      total: c.total,
    };
  });

  const chapters = detectChapters(months);
  for (const m of months) {
    delete m.byModel;
    delete m.total;
  }
  return {
    models: top.map((m) => ({
      model: m,
      display_name: prettyModel(m),
      short_name: shortModel(m),
      provider: modelProvider.get(m) ?? null,
      total_tokens: Math.round(totals.get(m)),
    })),
    series: [...top, 'Other'],
    months,
    chapters,
    note:
      'Tokens per month and model. Months with estimated_pct > 0 include Claude usage reconstructed from daily aggregates; ' +
      'where only a yearly per-model total exists it is spread over active days by message count, so the model mix of those months is approximate.',
  };
}
