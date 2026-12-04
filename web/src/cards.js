// The twelve share cards. Every renderer is a pure function of the decoded share object (`view`, as
// returned by unpackShare) and a few display options: same input, same markup. No DOM, no network.
//
//   renderCard(id, view, { theme, compass, handle, roast })  ->  HTML string
//   fitCard(element)                                         ->  shrinks the few auto-fit texts (browser only)
//
// Cards are fixed-size artboards in CSS px (348 x 590, the summary 540 x 675). The page scales them
// with a transform; the PNG exporter rasterises the same markup with CARD_CSS and the fonts inlined.

import { computeRhythmFromPayload, TIME_BANDS } from './core/rhythm.js';
import { computeEconomyAndUnits, READING_WPM, TYPING_WPM, WORDS_PER_NOVEL, SPOTIFY_PREMIUM_USD_PER_MONTH } from './core/economy.js';
import { computeAwards } from './core/awards.js';

export const SIZES = { portrait: { w: 348, h: 590 }, summary: { w: 540, h: 675 } };

export const CARDS = [
  { id: 'receipt', name: 'Compute receipt', file: '01-compute-receipt', size: 'portrait' },
  { id: 'eras', name: 'Model eras', file: '02-model-eras', size: 'portrait' },
  { id: 'reflexes', name: 'Your reflexes', file: '03-reflexes', size: 'portrait' },
  { id: 'talk', name: 'How you talked to machines', file: '04-talked-to-machines', size: 'portrait' },
  { id: 'peak', name: 'Peak day and year heatmap', file: '05-peak-day-heatmap', size: 'portrait' },
  { id: 'rhythm', name: 'Your weekly clock', file: '06-weekly-clock', size: 'portrait' },
  { id: 'economy', name: 'Who talked more?', file: '07-who-talked-more', size: 'portrait' },
  { id: 'units', name: 'In real-world units', file: '08-real-world-units', size: 'portrait' },
  { id: 'compass', name: 'Your AI compass', file: '09-compass', size: 'portrait', compass: true },
  { id: 'awards', name: 'Your awards', file: '10-awards', size: 'portrait' },
  { id: 'odds', name: 'Survival odds and agent roast', file: '11-survival-roast', size: 'portrait' },
  { id: 'summary', name: 'Summary', file: '12-summary', size: 'summary', compass: true },
];

export const COMPASS_KEYS = ['command', 'vibe', 'stack'];
export const COMPASSES = {
  command: {
    title: 'Command × Workflow',
    sub: 'Command & Workflow',
    labels: { top: 'BOSS', bottom: 'POLITE', left: 'VIBE CODER', right: 'MICROMANAGER' },
    short: { top: 'BOSS', bottom: 'POLITE', left: 'VIBE', right: 'MICRO' },
    quadrants: { 'top-left': 'Hands-Off Boss', 'top-right': 'Backseat Driver', 'bottom-left': 'Chill Delegator', 'bottom-right': 'Anxious Senior' },
  },
  vibe: {
    title: 'Vibe Check',
    sub: 'Vibe Check',
    labels: { top: 'UNHINGED', bottom: 'TOUCHES GRASS', left: 'NERD', right: 'SHIPPER' },
    short: { top: 'UNHINGED', bottom: 'TOUCHES GRASS', left: 'NERD', right: 'SHIPPER' },
    quadrants: { 'top-left': 'Compute Goblin', 'top-right': 'MRR Demon', 'bottom-left': 'Healthy Academic', 'bottom-right': 'Weekend Indie' },
  },
  stack: {
    title: 'Stack × Loyalty',
    sub: 'Stack & Loyalty',
    labels: { top: 'DAY-1 CHASER', bottom: 'LOYALIST', left: 'RESEARCH / INFRA', right: 'SAAS / PRODUCT' },
    short: { top: 'DAY-1 CHASER', bottom: 'LOYALIST', left: 'RESEARCH', right: 'PRODUCT' },
    quadrants: { 'top-left': 'SOTA Chaser', 'top-right': 'Hype Shipper', 'bottom-left': 'Purist', 'bottom-right': 'One-Stack Indie' },
  },
};

const CMD = 'npx llm-wrapped';

// ───────────────────────────── formatting ─────────────────────────────
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/=/g, '&#61;');
export function finite(value) {
  const n = typeof value === 'number' || typeof value === 'string' ? Number(value) : 0;
  return Number.isFinite(n) ? n : 0;
}
const int = (n) => Math.round(finite(n)).toLocaleString('en-US');
const r1 = (n) => +finite(n).toFixed(1);
const signed = (n) => `${n < 0 ? '−' : '+'}${Math.abs(n).toFixed(1)}`;
const coords = (pt) => `${signed(pt.x)}, ${signed(pt.y)}`;
const plural = (n, one, many = `${one}s`) => (n === 1 ? one : many);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => (iso ? `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}` : '');
const hour12 = (h) => `${((h + 11) % 12) + 1} ${h < 12 ? 'AM' : 'PM'}`;

/** 14.76B, 573M, 4.2M, 12K, 812 */
export function tok(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e7) return `${Math.round(n / 1e6)}M`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}K`;
  return int(n);
}
/** Compact count for words and messages: 1.2M, 182K, 4,210 */
const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e5 ? `${Math.round(n / 1e3)}K` : int(n));
const trimNum = (x) => String(+x.toFixed(2));
const axisValue = (v) => (v >= 1e9 ? `${trimNum(v / 1e9)}B` : v >= 1e6 ? `${trimNum(v / 1e6)}M` : v >= 1e3 ? `${trimNum(v / 1e3)}K` : String(v));

const isWeb = (v) => !!v.web;
/** True when the numbers are an assistant's own estimate from chat memory (the copy-paste prompt), not a log. */
const isEst = (v) => !!(v.web && v.is_memory_estimate);
export const MEMORY_NOTE = 'From chat memory';
const handleOf = (v, o) => o.handle ?? v.handle ?? null;
const fit = (html, width, cls = '') => `<span class="fit${cls ? ` ${cls}` : ''}" data-fit="${width}">${html}</span>`;
/** Card footer. Estimates say so on every card, next to the handle. */
function sig(v, o, room = 200) {
  const handle = handleOf(v, o);
  const who = isEst(v) ? fit(`${MEMORY_NOTE}${handle ? ` · ${esc(handle)}` : ' · by @afloresep'}`, room) : esc(handle ?? 'by @afloresep');
  return `<footer class="sig"><code>${CMD}</code><span>${who}</span></footer>`;
}
/**
 * What a card is called in the page chrome (dock, progress bar, studio tiles). An estimate from chat
 * memory has no receipt and no eras, so those two slides are named for what they do show.
 */
export function cardName(id, view = null) {
  const base = CARDS.find((c) => c.id === id)?.name ?? '';
  if (!view?.web) return base;
  if (isEst(view)) {
    if (id === 'receipt') return 'Activity summary';
    if (id === 'eras') return view.models.length ? 'Model mix' : view.web.topics.length ? 'Top topics' : 'Chat volume';
    if (id === 'peak') return 'Active days and peak hour';
    if (id === 'rhythm') return 'Your daily clock';
    return base;
  }
  if (id === 'receipt') return 'Message receipt';
  if (id === 'eras') return view.models.length ? base : 'Messages by month';
  return base;
}
/** The hour with the most prompts, or null when no hour was recorded. */
const peakHourOf = (v) => {
  const hours = v.peak_chaos.hourly_prompts_local ?? [];
  const max = Math.max(...hours, 0);
  return max > 0 ? hours.indexOf(max) : null;
};
const clock = (h) => `${String(h).padStart(2, '0')}:00`;
const periodLine = (v) => (v.period?.first_activity && v.period?.last_activity ? `${day(v.period.first_activity)} – ${day(v.period.last_activity)}` : String(finite(v.year)));

const ARROW = '<svg class="arr" viewBox="0 0 16 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="to"><path d="M1 5h13.5M10.5 1l4 4-4 4"/></svg>';

// One icon family: 24px grid, 1.6 stroke, round caps and joins.
const ICON = {
  command: '<path d="M4 8.5l4 4 4-7 4 7 4-4-1.6 9.5H5.6z"/>',
  workflow: '<circle cx="12" cy="5" r="2.2"/><circle cx="5" cy="19" r="2.2"/><circle cx="12" cy="19" r="2.2"/><circle cx="19" cy="19" r="2.2"/><path d="M12 7.2v9.6M5 16.8v-2.4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v2.4"/>',
  domain: '<path d="M9.5 3h5M10.5 3v6.2L5.2 18.4A1.8 1.8 0 0 0 6.8 21h10.4a1.8 1.8 0 0 0 1.6-2.6L13.5 9.2V3M7.7 15h8.6"/>',
  models: '<path d="M16 4h4v4M4 20L20 4M20 16v4h-4M14.5 14.5L20 20M4 4l5 5"/>',
  prompts: '<circle cx="12" cy="12" r="6.5"/><path d="M12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5"/>',
  swears: '<path d="M20 12.2a7.6 7.6 0 0 1-11.2 6.7L4 20.4l1.5-4.6A7.6 7.6 0 1 1 20 12.2z"/><path d="M9 12.2l2.2 2.2 4-4.4"/>',
};
const icon = (key) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[key]}</svg>`;

// ───────────────────────────── derived numbers ─────────────────────────────
/** Polite and impatient prompt counts with their top words; falls back to the compass metrics on old links. */
export function talkOf(v) {
  if (v.talk) return v.talk;
  const m = v.compass.metrics;
  const polite = Math.round((m.please_per_100_prompts * v.totals.human_prompts) / 100);
  return { polite_prompts: polite, impatient_prompts: Math.round(m.impatient_to_polite_ratio * Math.max(polite, 1)), polite_words: [], impatient_words: [], spanish_prompts: 0, prompts_audited: v.totals.human_prompts, please_prompts: polite };
}
/** "19:1" plus which side leads. */
export function ratioOf(v) {
  const t = talkOf(v);
  const politeLeads = t.polite_prompts > t.impatient_prompts;
  const [hi, lo] = politeLeads ? [t.polite_prompts, t.impatient_prompts] : [t.impatient_prompts, t.polite_prompts];
  return { politeLeads, text: lo ? `${Math.round(hi / lo)}:1` : `${int(hi)}:0`, label: politeLeads ? 'polite to impatient' : 'impatient to polite', short: politeLeads ? 'polite : impatient' : 'impatient : polite' };
}
const swearsByLang = (v) => (v.swear_jar?.by_lang ?? []).filter((l) => l.count > 0);
const sciencePct = (v) => {
  const m = v.compass.metrics;
  const hits = m.science_systems_prompts + m.saas_product_prompts;
  return hits ? Math.round((100 * m.science_systems_prompts) / hits) : null;
};
const quadrantOf = (pt) => `${pt.y >= 0 ? 'top' : 'bottom'}-${pt.x < 0 ? 'left' : 'right'}`;

// ═════════════════════════════ CARD 1: compute receipt ═════════════════════════════
const PAPER_W = 286;
function receiptEdge() {
  const tooth = 11, depth = 5, teeth = Math.round(PAPER_W / tooth), zig = [];
  for (let i = 0; i <= teeth; i++) zig.push(`${r1((i * 100) / teeth)}% ${i % 2 ? `${depth}px` : '0'}`);
  for (let i = teeth; i >= 0; i--) zig.push(`${r1((i * 100) / teeth)}% ${i % 2 ? `calc(100% - ${depth}px)` : '100%'}`);
  return zig.join(',');
}
/** Bar widths derived from the digits of the real total. */
function barcode(digits) {
  let x = 0;
  const bars = [];
  const bar = (w) => { bars.push(`<rect x="${x}" y="0" width="${w}" height="34"/>`); x += w; };
  const space = (w) => { x += w; };
  bar(2); space(1); bar(1); space(2);
  for (const d of digits.padStart(11, '0').split('').map(Number)) { bar((d % 3) + 1); space(((d + 1) % 2) + 1); bar(1 + (d > 6 ? 2 : 0)); space(1 + (d % 2)); bar(1); space(2); }
  bar(1); space(1); bar(2);
  return `<svg class="barcode" viewBox="0 0 ${x} 34" preserveAspectRatio="none" aria-hidden="true">${bars.join('')}</svg>`;
}

function cardReceipt(v, o) {
  const T = v.totals;
  const web = v.web;
  const handle = handleOf(v, o);
  const dates = v.period?.first_activity ? `${periodLine(v)}, ${finite(v.year)}` : String(finite(v.year));
  let head, table, totals, counts, digits;
  if (isEst(v)) {
    // an estimate has no word counts and no conversation list: models, three numbers, topics
    const models = v.models.slice(0, 3), topics = web.topics.slice(0, 3);
    head = `${esc(web.source)} · from chat memory`;
    table = models.length
      ? `<table>
<thead><tr><th scope="col">Model</th><th scope="col">Share</th></tr></thead>
<tbody>
${models.map((m) => `<tr><th scope="row">${esc(m.display_name)}</th><td>${Math.round(m.share_pct)}%</td></tr>`).join('\n')}
</tbody>
</table>`
      : '';
    totals = `<dl class="totals">
<div class="grand"><dt>Messages (est.)</dt><dd>~${int(web.messages)}</dd></div>
<div><dt>Active days</dt><dd>~${int(T.active_days)}</dd></div>
${v.compass.metrics.median_prompt_chars ? `<div><dt>Typical prompt</dt><dd>${int(v.compass.metrics.median_prompt_chars)} chars</dd></div>` : ''}
</dl>`;
    counts = topics.length
      ? `<table>
<thead><tr><th scope="col">Top topics</th><th scope="col">Rank</th></tr></thead>
<tbody>
${topics.map((t, i) => `<tr><th scope="row">${esc(t)}</th><td>${i + 1}</td></tr>`).join('\n')}
</tbody>
</table>`
      : '';
    digits = String(Math.max(0, Math.round(finite(web.messages))));
  } else if (web) {
    head = `${esc(web.source)} export · ${int(web.conversations)} ${plural(web.conversations, 'conversation')}`;
    table = `<table>
<thead><tr><th scope="col">Sender</th><th scope="col">Messages</th><th scope="col">Words</th></tr></thead>
<tbody>
<tr><th scope="row">You</th><td>${int(web.user_messages)}</td><td>${compact(web.words_typed)}</td></tr>
<tr><th scope="row">${esc(web.source)}</th><td>${int(web.assistant_messages)}</td><td>${compact(web.words_received)}</td></tr>
</tbody>
</table>`;
    totals = `<dl class="totals">
<div><dt>Messages</dt><dd>${int(web.messages)}</dd></div>
<div class="grand"><dt>Words typed</dt><dd>${int(web.words_typed)}</dd></div>
<div><dt>Words received</dt><dd>${int(web.words_received)}</dd></div>
</dl>`;
    counts = `<dl class="totals">
<div><dt>Conversations</dt><dd>${int(web.conversations)}</dd></div>
<div><dt>Active days</dt><dd>${int(T.active_days)}</dd></div>
<div><dt>Longest streak</dt><dd>${int(T.longest_streak_days)} ${plural(T.longest_streak_days, 'day')}</dd></div>
</dl>`;
    digits = String(Math.max(0, Math.round(finite(web.messages))));
  } else {
    // one to five lines; a longer tail is folded into "Other"
    const rows = v.providers.slice(0, 5).map((p) => ({ ...p }));
    for (const extra of v.providers.slice(5)) {
      const last = rows[4];
      last.label = 'Other';
      last.total_tokens += extra.total_tokens;
      last.cost_usd += extra.cost_usd;
    }
    head = T.accounts > T.providers
      ? `${finite(T.providers)} ${plural(T.providers, 'provider')} · ${finite(T.accounts)} accounts merged`
      : `${finite(T.providers)} ${plural(T.providers, 'provider')} · ${finite(T.models_used)} ${plural(T.models_used, 'model')}`;
    table = `<table>
<thead><tr><th scope="col">Provider</th><th scope="col">Tokens</th><th scope="col">List USD</th></tr></thead>
<tbody>
${rows.map((p) => `<tr><th scope="row">${esc(p.label)}</th><td>${tok(p.total_tokens)}</td><td>$${int(p.cost_usd)}</td></tr>`).join('\n')}
</tbody>
</table>`;
    totals = `<dl class="totals">
<div><dt>Total tokens</dt><dd>${tok(T.total_tokens)}</dd></div>
<div class="grand"><dt>List value</dt><dd>$${int(T.est_api_cost_usd)}</dd></div>
<div><dt>Cache hit</dt><dd>${T.cache_hit_rate_pct.toFixed(1)}%</dd></div>
</dl>`;
    counts = `<dl class="totals">
<div><dt>Sessions</dt><dd>${int(T.sessions)}</dd></div>
<div><dt>Sub-agents spawned</dt><dd>${int(T.subagents_spawned)}</dd></div>
<div><dt>Tool calls</dt><dd>${int(T.tool_calls)}</dd></div>
</dl>`;
    digits = String(Math.round(T.total_tokens_exact));
  }
  digits = digits.replace(/[^0-9]/g, '').slice(0, 24);
  const kind = isEst(v) ? 'Activity summary' : web ? 'Message receipt' : 'Compute receipt';
  return `<article class="aw-card c-receipt" aria-label="${kind}">
<div class="paper-wrap"><div class="paper" style="clip-path:polygon(${receiptEdge()})">
<h2>LLM Wrapped ${finite(v.year)}</h2>
<p class="r-center">${kind}</p>
<p class="r-center">${dates}</p>
<p class="r-center">${head}</p>
${[table, totals, counts].filter(Boolean).map((block) => `<hr>\n${block}`).join('\n')}
<p class="stamp"><span>Certified<br>${esc(v.compass.command.archetype)}</span></p>
${barcode(digits)}
<p class="r-center r-num">${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}</p>
<p class="r-center r-foot">${handle ? `${esc(handle)} · ` : ''}${CMD}</p>
</div></div>
</article>`;
}

// ═════════════════════════════ CARD 2: model eras ═════════════════════════════
const ERA = { W: 304, x0: 13, x1: 291, base: 316, head: 66 };

/** Stack layers for the chart: up to five named models plus Other, with the stacking order and colours. */
function eraSeries(v) {
  const web = isWeb(v);
  const value = (m) => (web ? m.messages : m.total_tokens);
  const names = v.eras.series.filter((s) => s !== 'Other');
  const monthly = (name) => v.eras.months.map((m) => (value(m) * (m.share_pct[name] ?? 0)) / 100);
  const all = names.map((name) => ({ name, values: monthly(name) })).map((s) => ({ ...s, total: s.values.reduce((a, b) => a + b, 0) })).filter((s) => s.total > 0);
  const named = all.slice(0, 5);
  // whatever is left: the sixth model, the payload's own "Other" and any rounding remainder
  const rest = v.eras.months.map((m, i) => Math.max(0, value(m) - named.reduce((a, s) => a + s.values[i], 0)));
  const restTotal = rest.reduce((a, b) => a + b, 0);
  const yearTotal = v.eras.months.reduce((a, m) => a + value(m), 0);
  const layers = [];
  if (!named.length) layers.push({ name: web ? 'Messages' : 'Tokens', values: rest, total: restTotal, colour: 'var(--s0)', solo: true });
  else if (restTotal > yearTotal * 0.002) layers.push({ name: 'Other', values: rest, total: restTotal, colour: 'var(--other)' });

  // chapters: the model that carries each one, and the month it peaks
  const chapters = v.eras.chapters.map((c) => {
    const a = c.start_month - 1, b = c.end_month - 1;
    let peak = a;
    for (let i = a; i <= b; i++) if (value(v.eras.months[i]) > value(v.eras.months[peak])) peak = i;
    let lead = null;
    for (const s of named) {
      const t = s.values.slice(a, b + 1).reduce((x, y) => x + y, 0);
      if (!lead || t > lead.t) lead = { name: s.name, t };
    }
    const name = c.title.replace(/\s+Era$/i, '').replace(/^Multi-Engine$/i, 'Multi-engine');
    return { range: c.label, name, peak, lead: lead?.name ?? null };
  });
  // bottom to top: the quiet remainder, models that never led a chapter, then each era on top of the last
  const order = new Map();
  chapters.forEach((c, i) => { if (c.lead && !order.has(c.lead)) order.set(c.lead, i); });
  // colours go to the era models first (biggest first), then to the rest
  const ranked = [...named.filter((s) => order.has(s.name)), ...named.filter((s) => !order.has(s.name))];
  ranked.forEach((s, i) => { s.colour = `var(--s${i})`; });
  const followers = named.filter((s) => !order.has(s.name)).sort((a, b) => a.total - b.total);
  const leaders = named.filter((s) => order.has(s.name)).sort((a, b) => order.get(a.name) - order.get(b.name));
  layers.push(...followers, ...leaders);
  const other = layers.filter((l) => l.name === 'Other');
  return { layers, legend: ranked.length > 1 || other.length ? [...ranked, ...other] : [], chapters, value, named };
}

function erasChart(v) {
  const { W, x0, x1, base, head } = ERA;
  const { layers, chapters, value } = eraSeries(v);
  const months = v.eras.months;
  const n = months.length, Hh = base + 19;
  const totals = months.map(value);
  const max = Math.max(...totals);
  if (!(max > 0)) return `<svg class="eras" viewBox="0 0 ${W} ${Hh}" width="${W}" height="${Hh}" role="img" aria-label="No monthly data"><path d="M0,${base}H${W}" stroke="var(--ink)" stroke-width="1" fill="none"/></svg>`;
  // scale: the tallest month leaves room for the chapter notes; every note must fit above its own peak
  const notes = chapters.length > 1 || (chapters.length === 1 && layers.length > 1) ? chapters : [];
  let k = (base - head) / max;
  notes.forEach((c, i) => { k = Math.min(k, (base - 25 - 20 * (notes.length - 1 - i)) / totals[c.peak]); });
  const xs = months.map((_, i) => r1(x0 + (i * (x1 - x0)) / Math.max(1, n - 1)));
  const bounds = Array.from({ length: layers.length + 1 }, () => []);
  months.forEach((_, i) => {
    let y = base;
    bounds[0][i] = r1(y);
    layers.forEach((l, j) => { y -= l.values[i] * k; bounds[j + 1][i] = r1(y); });
  });
  // the same easing on every boundary, flat at each month: values are exact at the month and layers never cross
  const seg = (xa, ya, xb, yb) => `C${r1((xa + xb) / 2)},${ya} ${r1((xa + xb) / 2)},${yb} ${xb},${yb}`;
  const area = (lower, upper) => {
    let d = `M${xs[0]},${upper[0]}`;
    for (let i = 1; i < n; i++) d += seg(xs[i - 1], upper[i - 1], xs[i], upper[i]);
    d += `L${xs[n - 1]},${lower[n - 1]}`;
    for (let i = n - 1; i > 0; i--) d += seg(xs[i], lower[i], xs[i - 1], lower[i - 1]);
    return `${d}Z`;
  };
  const top = bounds[layers.length];
  // two to four round gridlines under the tallest month
  let step = 1;
  for (let e = 0; e < 14 && step === 1; e++) for (const base10 of [1, 2, 2.5, 5]) { const s = base10 * 10 ** e; if (Math.floor(max / s) <= 4) { step = s; break; } }
  const rules = [], ruleLabels = [];
  for (let b = step; b <= max * 1.001 && rules.length < 4; b += step) {
    const y = r1(base - b * k);
    rules.push(`<path d="M0,${y}H${W}" stroke="var(--ink)" stroke-opacity=".34" stroke-width="1" stroke-dasharray="0 3.5" stroke-linecap="round" fill="none"/>`);
    // drawn over the areas with a paper halo, so a busy January cannot hide the scale
    ruleLabels.push(`<text x="0" y="${y - 4.5}" font-size="10" font-weight="600" fill="var(--muted)" stroke="var(--paper)" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${axisValue(b)}</text>`);
  }
  // staircase of chapter notes: the latest chapter sits highest, so no leader ever crosses a label
  const rows = notes.map((c, i) => Math.min(top[c.peak] - 13, 13 + 20 * (notes.length - 1 - i)));
  if (notes.length > 1 && top[notes[0].peak] - 13 >= rows[1] + 20) rows[0] = top[notes[0].peak] - 13;
  const noteSvg = notes.map((c, i) => {
    const x = xs[c.peak], t = top[c.peak], y = r1(rows[i]);
    const width = (c.range.length + c.name.length + 3) * 5.7; // generous estimate at 11px
    const tx = r1(Math.max(x - 6, Math.min(width, W)));
    return `<text x="${tx}" y="${y}" text-anchor="end" font-size="11" fill="var(--ink)"><tspan font-weight="800">${esc(c.range)}</tspan><tspan font-weight="500"> · ${esc(c.name)}</tspan></text>`
      + `<path d="M${r1(x - 3)},${r1(y - 3.5)}H${x}V${r1(t - 4.5)}" stroke="var(--ink)" stroke-width="1" fill="none"/><circle cx="${x}" cy="${t}" r="2.4" fill="var(--paper)" stroke="var(--ink)" stroke-width="1.2"/>`;
  }).join('\n');
  const peakIndex = totals.indexOf(max);
  return `<svg class="eras" viewBox="0 0 ${W} ${Hh}" width="${W}" height="${Hh}" role="img" aria-label="${isWeb(v) ? 'Messages' : 'Tokens'} per month, January to December ${finite(v.year)}. Peak month ${esc(months[peakIndex].label)}.">
${rules.join('\n')}
${layers.map((l, j) => `<path d="${area(bounds[j], bounds[j + 1])}" fill="${l.colour}" stroke="var(--paper)" stroke-width=".8" stroke-linejoin="round"/>`).join('\n')}
${ruleLabels.join('')}
<path d="M0,${base}H${W}" stroke="var(--ink)" stroke-width="1" fill="none"/>
${noteSvg}
${months.map((m, i) => `<text x="${xs[i]}" y="${base + 14.5}" text-anchor="middle" font-size="10" font-weight="500" fill="var(--muted)">${esc(m.label)}</text>`).join('')}
</svg>`;
}

/** Estimates have no monthly series: the model mix and the topics take the place of the chart. */
function cardMix(v, o) {
  const web = v.web;
  const T = v.totals;
  const models = v.models.slice(0, 5), topics = web.topics.slice(0, 5);
  const title = models.length ? `${finite(v.year)} model mix` : topics.length ? `${finite(v.year)} by topic` : `${finite(v.year)} in chats`;
  const mix = models.length
    ? `<ul class="mix">
${models.map((m, i) => `<li><b>${esc(m.display_name)}</b><span>${Math.round(m.share_pct)}%</span><i><u style="width:${Math.max(2, Math.min(100, m.share_pct)).toFixed(1)}%;background:var(--s${i})"></u></i></li>`).join('\n')}
</ul>`
    : '';
  const list = topics.length
    ? `<h3>Top topics</h3>
<ol class="topics">
${topics.map((t, i) => `<li><i>${i + 1}</i><span>${esc(t)}</span></li>`).join('\n')}
</ol>`
    : '';
  const bare = !mix && !list ? `<p class="mega">${fit(`~${compact(web.messages)}`, 300)}</p>\n<p class="mega-cap">messages, give or take</p>` : '';
  return `<article class="aw-card c-eras c-mix" aria-label="${esc(title)}">
<h2>${esc(title)}</h2>
<p class="sub">${models.length ? 'Share of your chats' : 'What you asked about'} · estimated by ${esc(web.source)}</p>
${[mix, list, bare].filter(Boolean).join('\n')}
<p class="stat">${fit(`About ${int(web.messages)} ${plural(web.messages, 'message')} on ${int(T.active_days)} ${plural(T.active_days, 'day')}.`, 304)}</p>
<p class="stat-cap">Recalled from memory, not counted from a log</p>
${sig(v, o)}
</article>`;
}

function cardEras(v, o) {
  if (isEst(v)) return cardMix(v, o);
  const web = v.web;
  const { legend, value, named } = eraSeries(v);
  const peak = v.eras.months.reduce((a, m) => (value(m) > value(a) ? m : a), v.eras.months[0]);
  const T = v.totals;
  const title = named.length ? `${finite(v.year)} model eras` : `${finite(v.year)} by month`;
  const stat = web
    ? `${int(web.messages)} messages in ${int(web.conversations)} ${plural(web.conversations, 'chat')}.`
    : `${finite(T.models_used)} ${plural(T.models_used, 'model')} across ${finite(T.providers)} ${plural(T.providers, 'provider')}.`;
  const cap = `Peak month: ${peak.label} · ${web ? `${int(peak.messages)} messages` : `${tok(peak.total_tokens)} tokens`}`;
  return `<article class="aw-card c-eras" aria-label="${esc(title)}">
<h2>${esc(title)}</h2>
<p class="sub">Monthly ${web ? 'messages' : 'tokens'} · Jan to Dec</p>
${erasChart(v)}
${legend.length ? `<ul class="legend">${legend.map((l) => `<li><i style="background:${l.colour}"></i>${esc(l.name)}</li>`).join('')}</ul>` : ''}
<p class="stat">${fit(esc(stat), 304)}</p>
<p class="stat-cap">${esc(cap)}</p>
${sig(v, o)}
</article>`;
}

// ═════════════════════════════ CARD 3: your reflexes ═════════════════════════════
function cardReflexes(v, o) {
  const rf = v.reflexes;
  const T = v.totals;
  const web = v.web;
  const top = rf?.top_command ?? null;
  const median = rf?.median_chars ?? v.compass.metrics.median_prompt_chars;
  const runners = (rf?.top_commands ?? []).slice(1, 5);
  const est = isEst(v);
  const hero = top
    ? `<p class="mega">${fit(`“${esc(top.phrase)}”`, 300)}</p>
<p class="times"><b>${int(top.count)} ${plural(top.count, 'time')}</b><span>as your entire prompt</span></p>
${runners.length ? `<p class="runners">${runners.map((c) => `${esc(c.phrase)} <b>${int(c.count)}</b>`).join(' · ')}</p>` : ''}`
    : est && !median
      ? `<p class="mega">${fit(`~${compact(web.messages)}`, 300)}</p>
<p class="times"><b>${plural(web.messages, 'message')}</b><span>by its estimate</span></p>`
      : `<p class="mega">${fit(int(median), 300)}</p>
<p class="times"><b>chars</b><span>in your ${est ? 'typical' : 'median'} prompt</span></p>`;
  const rows = [];
  if (est) {
    // only what the assistant was asked for: no retries, rollbacks or longest prompt to pretend about
    const hour = peakHourOf(v);
    if (top && median) rows.push([`${int(median)} chars`, 'typical prompt']);
    rows.push([`~${int(web.messages)}`, `${plural(web.messages, 'message')} on ${int(T.active_days)} ${plural(T.active_days, 'day')}`]);
    rows.push([int(rf?.apologies_count ?? 0), `${plural(rf?.apologies_count ?? 0, 'apology', 'apologies')} to the machine`]);
    if (hour != null) rows.push([clock(hour), 'peak hour']);
    rows.push([`${Math.round(v.peak_chaos.night_owl_pct_22_06 ?? 0)}%`, 'sent between 22:00 and 06:00']);
  } else if (web) {
    const ratio = web.words_typed ? web.words_received / web.words_typed : 0;
    rows.push([`${ratio >= 10 ? Math.round(ratio) : ratio.toFixed(1)}×`, `words back per word typed`]);
  } else {
    rows.push([String(rf?.actions_per_prompt ?? v.compass.metrics.tool_calls_per_prompt), `tool calls per prompt · ${int(T.tool_calls)} total`]);
  }
  if (est) { /* rows are complete */ }
  else if (top) rows.push([`${int(median)} chars`, `median prompt · longest ${int(rf.max_chars)}`]);
  else if (rf) rows.push([`${int(rf.max_chars)} chars`, `longest prompt · 95% under ${int(rf.p95_chars)}`]);
  if (rf && !est) {
    rows.push(
      [`${rf.short_prompts_pct}%`, `3 words or fewer · ${int(rf.short_prompts_count)} ${plural(rf.short_prompts_count, 'prompt')}`],
      [int(rf.retry_loop_count), 'retries · still, wrong, again'],
      [int(rf.rollback_count), 'rollbacks · undo, revert, broke'],
    );
  }
  return `<article class="aw-card c-reflex" aria-label="Your reflexes">
<h2>Your reflexes</h2>
<p class="sub">How you prompt</p>
${hero}
<ul class="spec">
${rows.map(([b, s]) => `<li><b>${esc(b)}</b><span>${esc(s)}</span></li>`).join('\n')}
</ul>
${sig(v, o)}
</article>`;
}

// ═════════════════════════════ CARD 4: how you talked to machines ═════════════════════════════
const LANGS = ['en', 'es', 'fr', 'de', 'pt', 'it'];
const wordList = (words, budget) => {
  const out = [];
  let used = 0;
  for (const w of words) {
    const piece = w.count > 1 ? `${w.word} ×${w.count}` : w.word;
    if (out.length && used + piece.length + 2 > budget) break;
    out.push(piece);
    used += piece.length + 2;
  }
  return out.join(', ');
};

function swearJar(v) {
  const jar = v.swear_jar;
  const t = talkOf(v);
  const hits = swearsByLang(v);
  const total = jar?.total_occurrences ?? 0;
  const zero = LANGS.filter((l) => !hits.some((h) => h.lang === l));
  const up = (l) => esc(l.toUpperCase());
  const est = isEst(v);
  const unlisted = est ? 'from memory' : 'listed words';
  if (!total) {
    return `<h3>Swear jar</h3>
<ul class="jar">
<li class="wide"><i>${LANGS.map(up).join(' ')}</i><span>${est ? 'None that it remembers' : 'Six languages checked, none found'}</span><b class="nil">0</b></li>
</ul>`;
  }
  // a rate alone is not enough: one swear in twenty prompts is not a habit
  const heavy = total >= 50 || ((jar.swear_rate_pct ?? 0) >= 3 && total >= 10);
  if (heavy && (jar.top_word || jar.top_strong_word?.count >= 10)) {
    const star = jar.top_strong_word && jar.top_strong_word.count >= 10 ? jar.top_strong_word : jar.top_word;
    const shown = hits.slice(0, 3);
    return `<div class="jar-head"><h3>Swear jar</h3>${jar.one_every_n_prompts ? `<p>1 every <b>${int(jar.one_every_n_prompts)}</b> ${plural(jar.one_every_n_prompts, 'prompt')}</p>` : ''}</div>
<div class="spot">
<p class="spot-word">${fit(`“${esc(star.word)}” × ${int(star.count)}`, 200)}</p>
<p class="spot-cap">${int(total)} swears<br>all year</p>
</div>
<ul class="jar tight">
${shown.map((l) => `<li><i>${up(l.lang)}</i><span>${esc(wordList(l.words, 34)) || unlisted}</span><b>${int(l.count)}</b></li>`).join('\n')}
</ul>`;
  }
  const rows = [];
  hits.slice(0, 2).forEach((l, i) => rows.push(`<li><i>${up(l.lang)}</i><span>${esc(wordList(l.words, i === 0 ? 74 : 34)) || unlisted}</span><b>${int(l.count)}</b></li>`));
  const others = hits.slice(2);
  if (others.length) rows.push(`<li class="wide"><i>${others.map((l) => up(l.lang)).join(' ')}</i><span>${others.map((l) => `${up(l.lang)} ${finite(l.count)}`).join(' · ')}</span><b>${int(others.reduce((a, l) => a + l.count, 0))}</b></li>`);
  else {
    let rest = zero;
    if (zero.includes('es') && t.spanish_prompts > 0 && rows.length < 2) {
      rows.push(`<li><i>ES</i><span>${int(t.spanish_prompts)} ${plural(t.spanish_prompts, 'prompt')} in Spanish, none</span><b class="nil">0</b></li>`);
      rest = zero.filter((l) => l !== 'es');
    }
    if (rest.length) rows.push(`<li class="wide"><i>${rest.map(up).join(' ')}</i><span>None</span><b class="nil">0</b></li>`);
  }
  const top = jar.top_word;
  return `<div class="jar-head"><h3>Swear jar</h3>${top ? `<p>top word <b>“${esc(top.word)}” × ${int(top.count)}</b></p>` : ''}</div>
<ul class="jar">
${rows.join('\n')}
</ul>`;
}

function cardTalk(v, o) {
  const t = talkOf(v);
  const rf = v.reflexes;
  const ratio = ratioOf(v);
  const est = isEst(v);
  const words = (list, kind) => (est ? `<li>${kind}</li>` : list.slice(0, 3).map((w) => `<li><b>${int(w.count)}</b> ${esc(w.word)}</li>`).join(''));
  const side = (count, label, list, hot, kind) => `<div class="side${hot ? ' hot' : ''}"><p class="big">${fit(int(count), 130)}</p><p class="lab">${label}</p><ul class="words">${words(list, kind)}</ul></div>`;
  // yells and ??? were never counted for an estimate: the clock takes their two slots
  const hour = peakHourOf(v);
  const tail = est
    ? `<div><dd>${hour == null ? int(v.swear_jar?.total_occurrences ?? 0) : `${hour}h`}</dd><dt>${hour == null ? 'swears' : 'peak hour'}</dt></div>
<div><dd>${Math.round(v.peak_chaos.night_owl_pct_22_06 ?? 0)}%</dd><dt>at night</dt></div>`
    : `<div><dd>${int(rf?.all_caps_yells ?? 0)}</dd><dt>ALL-CAPS<br>${plural(rf?.all_caps_yells ?? 0, 'yell')}</dt></div>
<div><dd>${int(rf?.panic_punctuation ?? 0)}</dd><dt>??? / !!!</dt></div>`;
  return `<article class="aw-card c-talk" aria-label="How you talked to machines">
<h2>How you talked<br>to machines</h2>
<div class="duel">
${side(t.polite_prompts, 'polite prompts', t.polite_words, ratio.politeLeads, 'please, thanks')}
${side(t.impatient_prompts, 'impatient prompts', t.impatient_words, !ratio.politeLeads, 'why, fix, still')}
</div>
<dl class="band">
<div><dd>${ratio.text}</dd><dt>${ratio.label.replace(' to ', '<br>to ')}</dt></div>
<div><dd>${int(rf?.apologies_count ?? 0)}</dd><dt>${plural(rf?.apologies_count ?? 0, 'apology', 'apologies')}</dt></div>
${tail}
</dl>
<section class="jar-wrap">
${swearJar(v)}
</section>
${sig(v, o)}
</article>`;
}

// ═════════════════════════════ CARD 5: peak day and the year in dots ═════════════════════════════
const OWL_THRESHOLD_PCT = 20;

function heatmap(v) {
  const hm = v.heatmap;
  if (!hm) return '';
  const W = 304;
  const offset = (new Date(Date.UTC(hm.year, 0, 1)).getUTCDay() + 6) % 7; // Monday on the top row
  const cols = Math.ceil((hm.days + offset) / 7);
  const pitch = W / cols, cell = r1(pitch - 1.2), H = r1(pitch * 7 - 1.2);
  const pos = (i) => ({ x: r1(Math.floor((i + offset) / 7) * pitch), y: r1(((i + offset) % 7) * pitch) });
  const by = [[], [], [], [], []];
  for (let i = 0; i < Math.min(366, hm.days); i++) {
    if (i === hm.peak_day_index) continue;
    const { x, y } = pos(i);
    by[+hm.levels[i] || 0].push(`M${x},${y}h${cell}v${cell}h${-cell}z`);
  }
  let streak = '';
  if (hm.streak_start_index != null && hm.streak_end_index != null) {
    const dayIndex = (value) => Math.max(0, Math.min(365, Math.trunc(finite(value))));
    const end = dayIndex(hm.streak_end_index);
    for (let i = dayIndex(hm.streak_start_index); i <= end; i++) {
      const { x, y } = pos(i);
      streak += `M${r1(x - 1.3)},${r1(y - 1.3)}h${r1(cell + 2.6)}v${r1(cell + 2.6)}h${r1(-cell - 2.6)}z`;
    }
  }
  let peak = '';
  if (hm.peak_day_index != null) {
    const { x, y } = pos(hm.peak_day_index);
    peak = `<rect class="peak" x="${r1(x - 1)}" y="${r1(y - 1)}" width="${r1(cell + 2)}" height="${r1(cell + 2)}" rx="1.3" fill="var(--accent)"/>`;
  }
  const monthStart = (m) => Math.round((Date.UTC(hm.year, m, 1) - Date.UTC(hm.year, 0, 1)) / 864e5);
  const labels = MONTHS.map((name, m) => `<text x="${pos(monthStart(m) + 6).x}" y="${r1(H + 11.5)}" font-size="9.5" font-weight="500" fill="var(--muted)">${name}</text>`).join('');
  const active = (hm.levels.match(/[1-4]/g) ?? []).length;
  return `<svg class="heat" viewBox="0 0 ${W} ${r1(H + 14)}" width="${W}" height="${r1(H + 14)}" role="img" aria-label="Every day of ${finite(hm.year)} as a dot: ${active} active days">
${streak ? `<path class="streak" d="${streak}" fill="var(--accent)" fill-opacity=".34"/>` : ''}
${by.map((d, level) => (d.length ? `<path d="${d.join('')}" fill="var(--h${level})"/>` : '')).join('')}
${peak}
${labels}
</svg>`;
}

function hourChart(v, owl) {
  const hours = v.peak_chaos.hourly_prompts_local ?? [];
  const max = Math.max(...hours, 0);
  if (!max) return '';
  const peakHour = hours.indexOf(max);
  const bw = 5, gap = 1.5, W = 24 * bw + 23 * gap, H = 36;
  return `<svg class="hist" viewBox="0 0 ${W} ${H + 14}" width="${W}" height="${H + 14}" role="img" aria-label="Prompts by hour of day, peaking at ${peakHour}:00">
${hours.map((val, i) => {
    const h = Math.max(1, r1((val / max) * H));
    const hot = owl ? i < 5 : i === peakHour;
    return `<rect x="${r1(i * (bw + gap))}" y="${r1(H - h)}" width="${bw}" height="${h}" fill="${hot ? 'var(--accent)' : 'var(--ink)'}"${hot ? '' : ' fill-opacity=".3"'}/>`;
  }).join('')}
<text x="0" y="${H + 12}" font-size="10" font-weight="500" fill="var(--muted)">00:00</text><text x="${W}" y="${H + 12}" text-anchor="end" font-size="10" font-weight="500" fill="var(--muted)">23:00</text>
</svg>`;
}

/** 24 cells, one per hour: the night hours tinted, the peak hour lit. All an estimate knows about the clock. */
function dayStrip(hour) {
  const W = 304, pitch = W / 24, cell = r1(pitch - 1.6), H = 26;
  const night = (h) => h >= 22 || h < 6;
  const cells = Array.from({ length: 24 }, (_, h) => `<rect x="${r1(h * pitch)}" y="0" width="${cell}" height="${H}" rx="1.5" fill="${h === hour ? 'var(--accent)' : night(h) ? 'var(--h2)' : 'var(--h0)'}"/>`).join('');
  const label = (h, text, anchor = 'start') => `<text x="${r1(h * pitch + (anchor === 'end' ? cell : 0))}" y="${H + 12}" text-anchor="${anchor}" font-size="9.5" font-weight="500" fill="var(--muted)">${text}</text>`;
  return `<svg class="heat" viewBox="0 0 ${W} ${H + 15}" width="${W}" height="${H + 15}" role="img" aria-label="The 24 hours of a day${hour == null ? '' : `, peak at ${clock(hour)}`}">
${cells}
${label(0, '00:00')}${label(6, '06:00')}${label(12, '12:00')}${label(18, '18:00')}${label(23, '23:00', 'end')}
</svg>`;
}

function cardPeakEst(v, o) {
  const T = v.totals;
  const hour = peakHourOf(v);
  const night = Math.round(v.peak_chaos.night_owl_pct_22_06 ?? 0);
  const perDay = v.web.messages / Math.max(T.active_days, 1);
  const rows = [];
  if (hour != null) rows.push(`<li><b>${clock(hour)}</b><span>Peak hour · ${hour12(hour)}</span></li>`);
  rows.push(`<li><b>${night}%</b><span>of messages between 22:00 and 06:00</span></li>`);
  rows.push(`<li><b>~${perDay >= 10 ? int(perDay) : r1(perDay)}</b><span>${plural(Math.round(perDay), 'message')} per active day</span></li>`);
  return `<article class="aw-card c-peak" aria-label="Active days and peak hour">
<h2>How often<br>you showed up</h2>
<p class="mega">${fit(int(T.active_days), 300)}</p>
<p class="mega-cap">active ${plural(T.active_days, 'day')} out of ${int(T.days_in_period)}<br>estimated by ${esc(v.web.source)}</p>
<div class="year">
${dayStrip(hour)}
<p class="heat-cap">Tinted: 22:00 to 06:00${hour == null ? '' : ' · peak hour in red'}</p>
</div>
<ul class="rows">
${rows.join('\n')}
</ul>
${sig(v, o)}
</article>`;
}

function cardPeak(v, o) {
  if (isEst(v)) return cardPeakEst(v, o);
  const pk = v.peak_chaos;
  const T = v.totals;
  const hours = pk.hourly_prompts_local ?? [];
  const peakHour = hours.indexOf(Math.max(...hours, 0));
  const owl = (pk.night_owl_pct_00_05 ?? 0) >= OWL_THRESHOLD_PCT;
  const bd = pk.busiest_token_day;
  const pd = pk.busiest_prompt_day;
  let title, mega, cap;
  if (owl) {
    title = 'Nothing good<br>happens at 3 AM';
    mega = `${Math.round(pk.night_owl_pct_00_05)}%`;
    cap = `of your prompts, midnight to 5 AM<br>${bd ? `busiest day ${day(bd.date)} · ${tok(bd.tokens)} tokens` : pd ? `busiest day ${day(pd.date)} · ${int(pd.prompts)} prompts` : ''}`;
  } else if (bd) {
    title = `What happened<br>on ${day(bd.date)}?`;
    mega = tok(bd.tokens);
    cap = `tokens in one day · ${bd.pct_of_year.toFixed(1)}% of the year<br>led by ${esc(bd.top_model)}`;
  } else if (pd) {
    title = `What happened<br>on ${day(pd.date)}?`;
    mega = int(pd.prompts);
    cap = `prompts in one day<br>your busiest of ${finite(v.year)}`;
  } else {
    title = `${finite(v.year)}, day by day`;
    mega = int(T.active_days);
    cap = 'active days';
  }
  const st = pk.longest_streak;
  const heatCap = `${int(T.active_days)} active ${plural(T.active_days, 'day')}${st?.days > 1 ? ` · ${finite(st.days)}-day streak (${day(st.start)} ${ARROW} ${day(st.end)})` : ''}`;
  const rows = [];
  const ls = pk.longest_session;
  if (ls) rows.push(`<li><b>${int(ls.messages)} turns</b><span>Longest session · ${finite(ls.active_hours)}h active</span></li>`);
  else if (v.web) rows.push(`<li><b>${int(v.web.conversations)} ${plural(v.web.conversations, 'chat')}</b><span>${int(v.web.messages)} messages back and forth</span></li>`);
  if (hours.length) {
    const record = pd ? ` · record ${int(pd.prompts)} prompts on ${day(pd.date)}` : '';
    rows.push(`<li class="with-chart"><b>${String(peakHour).padStart(2, '0')}:00</b>${hourChart(v, owl)}<span>Peak hour${record}</span></li>`);
  }
  return `<article class="aw-card c-peak" aria-label="Peak day and year heatmap">
<h2>${title}</h2>
<p class="mega">${fit(mega, 300)}</p>
<p class="mega-cap">${cap}</p>
<div class="year">
${heatmap(v)}
<p class="heat-cap">${heatCap}</p>
</div>
<ul class="rows">
${rows.join('\n')}
</ul>
${sig(v, o)}
</article>`;
}

// ═════════════════════════════ CARD 6: your weekly clock ═════════════════════════════
const BAND_HOURS = { morning: '06–12', afternoon: '12–18', evening: '18–24', night: '00–06' };

/** Seven bars, Monday to Sunday. The busiest day is the one in the accent colour, with its share on top. */
function weekChart(rh) {
  const W = 304, top = 18, tall = 192, base = top + tall, H = base + 18;
  const pitch = W / 7, bw = 30;
  const max = Math.max(...rh.weekdays.map((d) => d.count), 1);
  const peak = rh.busiest_weekday.index;
  const unit = rh.unit === 'active_days' ? 'Active days' : 'Prompts';
  const bars = rh.weekdays.map((d, i) => {
    const h = d.count ? Math.max(2, r1((d.count / max) * tall)) : 0;
    const x = r1(i * pitch + (pitch - bw) / 2), mid = r1(x + bw / 2), hot = i === peak;
    return (h ? `<rect x="${x}" y="${r1(base - h)}" width="${bw}" height="${h}" fill="${hot ? 'var(--accent)' : 'var(--ink)'}"/>` : '')
      + (hot ? `<text x="${mid}" y="${r1(base - h - 6)}" text-anchor="middle" font-size="12" font-weight="800" fill="var(--accent)" style="font-variant-numeric:tabular-nums">${d.pct}%</text>` : '')
      + `<text x="${mid}" y="${base + 14.5}" text-anchor="middle" font-size="10.5" font-weight="${hot ? 800 : 500}" fill="${hot ? 'var(--ink)' : 'var(--muted)'}">${d.short}</text>`;
  }).join('');
  return `<svg class="week" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${unit} by weekday, Monday to Sunday. Busiest: ${rh.busiest_weekday.name}, ${rh.busiest_weekday.share_pct}%.">
${bars}
<path d="M0,${base + 0.5}H${W}" stroke="var(--ink)" stroke-width="1" fill="none"/>
</svg>`;
}

/** One bar split by time of day, with the four shares under it. The largest block carries the accent. */
function dayBands(rh) {
  const bands = TIME_BANDS.map((b) => rh.time_bands[b.key]);
  return `<div class="tod" role="img" aria-label="${esc(bands.map((b) => `${b.label} ${b.pct}%`).join(', '))}">${bands.map((b) => (b.pct > 0 ? `<i${b.key === rh.top_band ? ' class="hot"' : ''} style="flex:${b.pct}"></i>` : '')).join('')}</div>
<dl class="tod-key">
${bands.map((b) => `<div${b.key === rh.top_band ? ' class="hot"' : ''}><dd>${b.pct}%</dd><dt>${b.label}<span>${BAND_HOURS[b.key]}</span></dt></div>`).join('\n')}
</dl>`;
}

/** An estimate carries one peak hour and a night share: no weekdays, no histogram. */
function cardRhythmEst(v, o) {
  const T = v.totals;
  const hour = peakHourOf(v);
  const night = Math.max(0, Math.min(100, Math.round(v.peak_chaos.night_owl_pct_22_06 ?? 0)));
  // a reply with neither a peak hour nor a night share says nothing about the clock
  const known = hour != null || night > 0;
  const hero = hour != null
    ? [clock(hour), `your peak hour, give or take · ${hour12(hour)}`]
    : known
      ? [`${night}%`, 'of your messages, sent between 22:00 and 06:00']
      : [`~${int(T.active_days)}`, `active ${plural(T.active_days, 'day')} out of ${int(T.days_in_period)}`];
  return `<article class="aw-card c-rhythm" aria-label="Your daily clock">
<h2>Your daily<br>clock</h2>
<p class="sub">When you show up · estimated by ${esc(v.web.source)}</p>
<p class="mega">${fit(hero[0], 300)}</p>
<p class="mega-cap">${hero[1]}</p>
${known ? `<div class="tod" role="img" aria-label="${night}% between 22:00 and 06:00, ${100 - night}% in the daytime">${night > 0 ? `<i class="hot" style="flex:${night}"></i>` : ''}${night < 100 ? `<i style="flex:${100 - night}"></i>` : ''}</div>
<dl class="tod-key two">
<div class="hot"><dd>${night}%</dd><dt>Night<span>22–06</span></dt></div>
<div><dd>${100 - night}%</dd><dt>Daytime<span>06–22</span></dt></div>
</dl>` : ''}
<p class="stat">${fit(known ? 'Weekdays not recorded' : 'No clock on record', 304)}</p>
<p class="stat-cap">${known ? 'A memory keeps the hour, not the calendar' : 'The reply had no peak hour and no night share'}</p>
${sig(v, o)}
</article>`;
}

function cardRhythm(v, o) {
  if (isEst(v)) return cardRhythmEst(v, o);
  const rh = computeRhythmFromPayload(v);
  const byDays = rh.unit === 'active_days';
  const label = rh.rhythm_label ?? (rh.busiest_weekday ? `${rh.busiest_weekday.name}s lead` : 'No clock on record');
  const cap = [];
  if (rh.weekend_pct != null) cap.push(`${rh.weekend_pct}% ${byDays ? 'of active days ' : ''}on weekends`);
  if (rh.peak_hour != null) cap.push(`Peak ${clock(rh.peak_hour)}`);
  return `<article class="aw-card c-rhythm" aria-label="Your weekly clock">
<h2>Your weekly<br>clock</h2>
<p class="sub">When you actually think${byDays ? ' · by active day' : ''}</p>
${rh.busiest_weekday ? weekChart(rh) : ''}
${rh.hours_total ? dayBands(rh) : ''}
<p class="stat">${fit(esc(label), 304)}</p>
<p class="stat-cap">${cap.length ? esc(cap.join(' · ')) : 'No timestamps in this link'}</p>
${sig(v, o)}
</article>`;
}

// ═════════════════════════════ CARD 7: who talked more ═════════════════════════════
const novels = (n) => `${n >= 100 ? int(n) : n} ${n === 1 ? 'novel' : 'novels'}`;
const approx = (exact) => (exact ? '' : '~');
/** An estimated word count, without digits it has not earned: 99,960 -> 100K */
const rough = (n) => (n >= 1e4 && n < 1e6 ? `${Math.round(n / 1e3)}K` : compact(n));

function cardEconomy(v, o) {
  const { word_economy: we, real_world_units: ru } = computeEconomyAndUnits(v);
  const T = v.totals;
  // a ratio is only printed when both sides were measured or derived from measured lengths
  const counted = we.ratio_ai_to_human != null && we.ai_words_basis !== 'assumed_reply_length' && we.human_words_basis !== 'assumed_prompt_length';
  const longBar = Math.max(we.human_words, we.ai_words, 1);
  const width = (n) => `${Math.max(0.4, Math.min(100, (100 * n) / longBar)).toFixed(2)}%`;
  const you = we.human_words > 0 && we.human_words_basis !== 'assumed_prompt_length';
  const side = (name, words, exact, nov, hot) => `<li${hot ? ' class="hot"' : ''}><b>${name}</b><span>${words == null ? 'not counted' : `<b>${exact ? compact(words) : `~${rough(words)}`}</b> words${nov >= 0.1 ? ` · ${novels(nov)}` : ''}`}</span><i>${words == null ? '' : `<u style="width:${width(words)}"></u>`}</i></li>`;
  const rows = [];
  if (we.longest_prompt_chars) rows.push(['Longest single prompt', `${int(we.longest_prompt_chars)} chars`]);
  if (we.median_prompt_chars) rows.push([isEst(v) ? 'Typical prompt' : 'Median prompt', `${int(we.median_prompt_chars)} chars`]);
  if (counted && we.ai_words_per_prompt != null) rows.push(['AI words per prompt', int(we.ai_words_per_prompt)]);
  if (!counted && ru.messages.per_active_day != null) rows.push(['Messages per active day', `~${ru.messages.per_active_day >= 10 ? int(ru.messages.per_active_day) : ru.messages.per_active_day}`]);
  const [a, b] = counted ? we.ratio_label.split(' : ') : [];
  const hero = counted
    ? `<p class="mega">${fit(`${a} : <em>${b}</em>`, 300)}</p>
<p class="mega-cap">for every word you typed, AI wrote ${b} back</p>`
    : `<p class="mega">${fit(`${isEst(v) ? '~' : ''}${compact(we.prompts_total)}`, 300)}</p>
<p class="mega-cap">${plural(we.prompts_total, 'message')} from you${isEst(v) ? `, as ${esc(v.web.source)} remembers it` : ''}</p>`;
  return `<article class="aw-card c-economy" aria-label="Who talked more?">
<h2>Who talked<br>more?</h2>
<p class="sub">${counted ? 'Input vs. output words' : isEst(v) ? `Words were not counted · estimated by ${esc(v.web.source)}` : 'Words were not counted'}</p>
${hero}
<ul class="versus">
${side('You', you ? we.human_words : null, we.human_words_exact, we.human_novels, false)}
${side('AI', counted ? we.ai_words : null, true, we.ai_novels, true)}
</ul>
${rows.length ? `<dl class="ledger">
${rows.map(([dt, dd]) => `<div><dt>${dt}</dt><dd>${esc(dd)}</dd></div>`).join('\n')}
</dl>` : ''}
<p class="stat">${fit(esc(counted ? we.verdict : T.active_days ? 'No transcript, no word count.' : we.verdict), 304)}</p>
${sig(v, o)}
</article>`;
}

// ═════════════════════════════ CARD 8: in real-world units ═════════════════════════════
const num1 = (n) => (n >= 1000 ? int(n) : String(r1(n)));
const big = (value, unit) => `${value} <small>${unit}</small>`;
/** A stretch of hours as [number, unit]: days from two days up, minutes under an hour, null under a minute. */
export function duration(hours) {
  if (hours >= 48) return [num1(hours / 24), 'days'];
  if (r1(hours) >= 1) return [num1(hours), r1(hours) === 1 ? 'hour' : 'hours'];
  const minutes = Math.round(hours * 60);
  return minutes >= 1 ? [String(minutes), minutes === 1 ? 'minute' : 'minutes'] : null;
}

function cardUnits(v, o) {
  const { word_economy: we, real_world_units: ru } = computeEconomyAndUnits(v);
  const T = v.totals;
  const est = isEst(v);
  const typed = we.human_words > 0 && we.human_words_basis !== 'assumed_prompt_length';
  const readable = we.ai_words > 0 && we.ai_words_basis !== 'assumed_reply_length';
  const reading = readable ? duration(we.ai_words / (READING_WPM * 60)) : null;
  const typing = typed ? duration(we.human_words / (TYPING_WPM * 60)) : null;
  const rows = [];
  const typingRow = () => typing && rows.push([`${approx(we.human_words_exact)}${typing[0]} ${typing[1]}`, `pure typing at ${TYPING_WPM} wpm`]);
  const novelRow = () => readable && we.ai_novels >= 0.1 && rows.push([novels(we.ai_novels), `written back to you at ${int(WORDS_PER_NOVEL)} words each`]);
  const bookRow = (tail) => ru.war_and_peace_full && rows.push([`${int(ru.war_and_peace_full)}×`, `War &amp; Peace, full context${tail && ru.war_and_peace_output ? ` · ${int(ru.war_and_peace_output)}× output alone` : ''}`]);
  const messageRow = () => ru.messages.total && rows.push([int(ru.messages.total), `${plural(ru.messages.total, 'message')} ${ru.messages.ai ? 'sent and received' : 'sent'}${ru.messages.per_active_day != null ? ` · ${ru.messages.per_active_day} per active day` : ''}`]);
  let mega, cap;
  const months = ru.spotify_premium_months;
  if (months != null && months >= 1) {
    const years = months / 12;
    mega = months >= 12 ? big(years >= 10 ? int(years) : r1(years), r1(years) === 1 ? 'year' : 'years') : big(int(months), months === 1 ? 'month' : 'months');
    cap = `of Spotify Premium at list API value<br>${months >= 12 ? `${int(months)} months at ` : ''}$${SPOTIFY_PREMIUM_USD_PER_MONTH} a month`;
    if (reading) rows.push([`${reading[0]} ${reading[1]}`, `reading AI output nonstop at ${READING_WPM} wpm`]);
    typingRow();
    bookRow(true);
    novelRow();
  } else if (reading) {
    // no price to convert (a chat export, or a year too light for a month of anything): reading time leads
    mega = big(reading[0], reading[1]);
    cap = `of nonstop reading at ${READING_WPM} wpm<br>to get through what ${v.web ? esc(v.web.source) : 'AI'} wrote back`;
    typingRow();
    bookRow(false);
    novelRow();
    messageRow();
  } else {
    // an estimate from memory, or next to nothing on record: messages are the only scale there is
    const n = ru.messages.human;
    mega = `${est ? '~' : ''}${compact(n)}`;
    cap = `${plural(n, 'message')}${est ? `, by ${esc(v.web.source)}'s estimate` : ' on record'}${ru.messages.per_active_day != null ? `<br>about ${ru.messages.per_active_day >= 10 ? int(ru.messages.per_active_day) : ru.messages.per_active_day} per active day` : ''}`;
    typingRow();
    if (typed && we.human_novels >= 0.1) rows.push([`~${novels(we.human_novels)}`, `typed by you at ${int(WORDS_PER_NOVEL)} words each`]);
    if (T.active_days && T.days_in_period) rows.push([`${est ? '~' : ''}${int(T.active_days)} of ${int(T.days_in_period)}`, 'days you showed up']);
  }
  return `<article class="aw-card c-units" aria-label="In real-world units">
<h2>In real-world<br>units</h2>
<p class="sub">Putting the year to scale</p>
<p class="mega">${fit(mega, 300)}</p>
<p class="mega-cap">${cap}</p>
<ul class="rows">
${rows.slice(0, 4).map(([b, s]) => `<li><b>${b}</b><span>${s}</span></li>`).join('\n')}
</ul>
${sig(v, o)}
</article>`;
}

// ═════════════════════════════ CARD 9: your AI compass ═════════════════════════════
/**
 * A 2x2 compass. Scores run -10..+10; +y is up. Quadrant names sit in the outer corners; the active
 * one moves to the corner nearest the centre when the plotted point would sit on it.
 */
function compassSvg({ S, side, capH, labels, pt, names = null, labelSize = 10, nameSize = 10 }) {
  const active = quadrantOf(pt);
  const W = S + side * 2, Hh = S + capH * 2, x0 = side, y0 = capH, half = S / 2, cx = x0 + half, cy = y0 + half;
  const px = r1(x0 + ((pt.x + 10) / 20) * S), py = r1(y0 + ((10 - pt.y) / 20) * S);
  const quad = { 'top-left': [x0, y0], 'top-right': [cx, y0], 'bottom-left': [x0, cy], 'bottom-right': [cx, cy] };
  const lh = nameSize + 2;
  const quads = Object.values(quad).map(([qx, qy], i) => `<rect x="${qx}" y="${qy}" width="${half}" height="${half}" fill="var(--q${i})"/>`).join('');
  let grid = '';
  for (let i = 1; i < 10; i++) {
    if (i === 5) continue;
    const off = r1((i * S) / 10);
    grid += `M${r1(x0 + off)},${y0}v${S}M${x0},${r1(y0 + off)}h${S}`;
  }
  // the coordinate readout: to the right of the point when it fits inside the quadrant, else centred under or over it
  const coordW = nameSize * 5;
  const right = px + 11 + coordW < (px < cx ? cx : x0 + S) - 4;
  const below = py + 14 + nameSize < y0 + S - 3;
  const readX = right ? px + 11 : r1(Math.min(Math.max(px, x0 + 5 + coordW / 2), x0 + S - 5 - coordW / 2));
  const readY = r1(right ? (py + 9 + nameSize < y0 + S - 3 ? py + 6 + nameSize : py - 7) : below ? py + 12 + nameSize : py - 13);
  const busy = { l: Math.min(px - 12, right ? px : readX - coordW / 2), r: Math.max(px + 12, right ? readX + coordW : readX + coordW / 2), t: Math.min(py - 12, readY - nameSize), b: Math.max(py + 12, readY + 3) };
  let nameText = '';
  if (names) {
    for (const [k, [qx, qy]] of Object.entries(quad)) {
      const isTop = k.startsWith('top'), isLeft = k.endsWith('left'), isActive = k === active;
      const words = names[k].split(' ');
      const lines = [words.slice(0, -1).join(' '), words.at(-1)].filter(Boolean);
      const w = Math.max(...lines.map((l) => l.length)) * nameSize * 0.6, h = lh * lines.length;
      const box = (inner) => {
        const atLeft = isLeft !== inner, atTop = isTop !== inner;
        const l = atLeft ? qx + 8 : qx + half - 8 - w, t = atTop ? qy + 7 : qy + half - 8 - h;
        return { atLeft, atTop, l, r: l + w, t, b: t + h };
      };
      const hits = (b) => b.l < busy.r + 3 && busy.l - 3 < b.r && b.t < busy.b + 3 && busy.t - 3 < b.b;
      let at = box(false);
      if (isActive && hits(at) && !hits(box(true))) at = box(true);
      const tx = at.atLeft ? qx + 8 : qx + half - 8;
      const firstY = at.atTop ? qy + 7 + nameSize : qy + half - 8 - lh * (lines.length - 1);
      nameText += `<text x="${tx}" y="${r1(firstY)}" text-anchor="${at.atLeft ? 'start' : 'end'}" font-size="${nameSize}" font-weight="${isActive ? 800 : 500}" fill="var(--ink)"${isActive ? '' : ' fill-opacity=".74"'}>`
        + lines.map((l, i) => `<tspan x="${tx}"${i ? ` dy="${lh}"` : ''}>${esc(l)}</tspan>`).join('') + '</text>';
    }
  }
  const axisLabel = (t, x, y, rot) => `<text x="${x}" y="${y}"${rot ? ` transform="rotate(${rot} ${x} ${y})"` : ''} text-anchor="middle" font-size="${labelSize}" font-weight="700" letter-spacing=".09em" fill="var(--ink)">${esc(t)}</text>`;
  const readout = names ? `<text x="${readX}" y="${readY}" text-anchor="${right ? 'start' : 'middle'}" font-size="${nameSize}" font-weight="700" fill="var(--ink)" style="font-variant-numeric:tabular-nums">${coords(pt)}</text>` : '';
  return `<svg class="compass" viewBox="0 0 ${W} ${Hh}" width="${W}" height="${Hh}" role="img" aria-label="${esc(`${labels.top} to ${labels.bottom} against ${labels.left} to ${labels.right}; plotted at ${coords(pt)}`)}">
${quads}
<path d="${grid}" stroke="var(--grid)" stroke-width=".6" fill="none"/>
<path d="M${cx},${y0}v${S}M${x0},${cy}h${S}" stroke="var(--axis)" stroke-width="1.25" fill="none"/>
<rect x="${x0}" y="${y0}" width="${S}" height="${S}" fill="none" stroke="var(--axis)" stroke-width="1.25"/>
${nameText}
<path d="M${px},${py}V${cy}M${px},${py}H${cx}" stroke="var(--ink)" stroke-width=".9" stroke-dasharray="2 2.5" fill="none"/>
<circle cx="${px}" cy="${py}" r="10.5" fill="var(--halo)"/>
<circle class="dot" cx="${px}" cy="${py}" r="6" fill="var(--ink)" stroke="var(--paper)" stroke-width="2"/>
${readout}
${axisLabel(labels.top, cx, r1(y0 - (names ? 6.5 : 7)))}
${axisLabel(labels.bottom, cx, r1(y0 + S + (names ? 6.5 : 7) + labelSize * 0.76))}
${axisLabel(labels.left, r1(x0 - 7), cy, -90)}
${axisLabel(labels.right, r1(x0 + S + 7), cy, 90)}
</svg>`;
}

/** The month where one model carried the largest share of the tokens. */
function loyalMonth(v) {
  const value = (m) => (isWeb(v) ? m.messages : m.total_tokens);
  const year = v.eras.months.reduce((a, m) => a + value(m), 0);
  let best = null;
  for (const m of v.eras.months) {
    if (value(m) < year * 0.02) continue;
    for (const [name, share] of Object.entries(m.share_pct)) {
      if (name !== 'Other' && (!best || share > best.share)) best = { label: m.label, name, share };
    }
  }
  return best;
}

function compassFooter(key, v) {
  const T = v.totals;
  const m = v.compass.metrics;
  const sci = sciencePct(v);
  const est = isEst(v);
  if (key === 'command') {
    const ratio = ratioOf(v);
    const hits = swearsByLang(v);
    let swears = 'None';
    if (hits.length > 1) swears = `${int(hits[0].count)} ${hits[0].lang.toUpperCase()} · ${int(hits[1].count)} ${hits[1].lang.toUpperCase()}`;
    else if (hits.length === 1) swears = `${int(hits[0].count)} ${hits[0].lang.toUpperCase()} · 0 ${hits[0].lang === 'es' ? 'EN' : 'ES'}`;
    const traits = [
      ['command', 'Command', ratio.politeLeads ? 'Polite' : 'Boss', ratio.text],
      ['workflow', 'Workflow', T.subagents_spawned > 0 ? 'Delegator' : v.web ? 'Chat' : 'Solo', T.subagents_spawned > 0 ? int(T.subagents_spawned) : est ? `${int(T.active_days)} days` : v.web ? int(v.web.conversations) : `${m.tool_calls_per_prompt}/prompt`],
      ['domain', 'Domain', sci == null ? 'Undeclared' : sci >= 50 ? 'Science' : 'Product', sci == null ? '' : `${sci >= 50 ? sci : 100 - sci}%`],
      ['models', 'Models', T.models_used ? `${finite(T.models_used)} ${est ? 'named' : 'tried'}` : 'Not recorded', ''],
      ['prompts', 'Prompts', est && !m.median_prompt_chars ? 'Not recorded' : `${int(m.median_prompt_chars)} chars`, ''],
      ['swears', 'Swears', swears, ''],
    ];
    return `<dl class="traits">
${traits.map(([k, dt, dd, stat]) => `<div>${icon(k)}<dt>${dt}</dt><dd>${esc(dd)}${stat ? ` <span>${esc(stat)}</span>` : ''}</dd></div>`).join('\n')}
</dl>`;
  }
  if (key === 'vibe') {
    const sciP = sci ?? 50, saasP = 100 - sciP;
    const ls = v.peak_chaos.longest_session;
    const hour = peakHourOf(v);
    const facts = est
      ? [['Messages', `~${int(v.web.messages)}`], ['Active days', `~${int(T.active_days)}`], ['Peak hour', hour == null ? 'Not recorded' : clock(hour)], ['After 10 PM', `${Math.round(v.peak_chaos.night_owl_pct_22_06 ?? 0)}%`]]
      : [
          v.web ? ['Messages', int(v.web.messages)] : ['Tokens', tok(T.total_tokens)],
          ls ? ['Longest session', `${int(ls.messages)} turns`] : ['Active days', int(T.active_days)],
          ['Streak', `${T.longest_streak_days} ${plural(T.longest_streak_days, 'day')}`],
          v.web ? ['Conversations', int(v.web.conversations)] : ['Subagents', int(T.subagents_spawned)],
        ];
    return `<div class="split" role="img" aria-label="${sciP}% science and systems, ${saasP}% SaaS and product">
<p><span><b>${sci == null ? '–' : `${sciP}%`}</b> Science &amp; Systems</span><span><b>${sci == null ? '–' : `${saasP}%`}</b> SaaS &amp; Product</span></p>
<div class="bar"><i style="flex:${sciP}"></i><i style="flex:${saasP}"></i></div>
</div>
<dl class="facts">
${facts.map(([dt, dd]) => `<div><dt>${dt}</dt><dd>${esc(dd)}</dd></div>`).join('\n')}
</dl>`;
  }
  const top = v.providers[0];
  const loyal = loyalMonth(v);
  const lead = v.models[0];
  const rows = est
    ? [
        ['Models named', T.models_used ? int(T.models_used) : 'Not recorded'],
        ['Source', v.web.source],
        ['Top model', lead ? `${lead.display_name} · ${Math.round(lead.share_pct)}%` : 'Not recorded'],
        ['Top topic', v.web.topics[0] ?? 'Not recorded'],
      ]
    : [
        ['Models tried', T.models_used ? int(T.models_used) : 'Not recorded'],
        ['Providers', int(T.providers)],
        ['Top provider', top ? `${top.label} · ${top.share_pct.toFixed(1)}%` : 'None'],
        ['Most loyal month', loyal ? `${loyal.label} · ${Math.round(loyal.share)}% ${loyal.name}` : 'Not recorded'],
      ];
  return `<dl class="ledger">
${rows.map(([dt, dd]) => `<div><dt>${dt}</dt><dd>${esc(dd)}</dd></div>`).join('\n')}
</dl>`;
}

function cardCompass(v, o) {
  const key = COMPASS_KEYS.includes(o.compass) ? o.compass : 'command';
  const def = COMPASSES[key];
  const c = v.compass[key];
  const pt = { x: c.x, y: c.y };
  return `<article class="aw-card c-compass k-${key}" aria-label="${esc(`${c.archetype}, ${def.title}`)}">
<h2>${fit(esc(c.archetype), 304)}</h2>
<p class="sub">LLM Wrapped · ${esc(def.sub)}</p>
${compassSvg({ S: 264, side: 20, capH: 17, labels: def.labels, pt, names: def.quadrants })}
${compassFooter(key, v)}
${sig(v, o)}
</article>`;
}

// ═════════════════════════════ CARD 10: your awards ═════════════════════════════
// One glyph per AWARD_ICONS key. Same family as ICON: 24px grid, 1.6 stroke, round caps and joins.
export const AWARD_ICON = {
  crown: '<path d="M4 8.5l4 4 4-7 4 7 4-4-1.6 9.5H5.6z"/>',
  repeat: '<path d="M16.5 3l3.5 3.5-3.5 3.5M4 11.5V10a3.5 3.5 0 0 1 3.5-3.5H20M7.5 21L4 17.5 7.5 14M20 12.5V14a3.5 3.5 0 0 1-3.5 3.5H4"/>',
  layers: '<path d="M12 3.5l8.5 4.5-8.5 4.5L3.5 8zM3.5 12l8.5 4.5 8.5-4.5M3.5 16l8.5 4.5 8.5-4.5"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.3 3.7 5.1 3.7 8.5s-1.2 6.2-3.7 8.5c-2.5-2.3-3.7-5.1-3.7-8.5S9.5 5.8 12 3.5z"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
  handshake: '<path d="M2.5 7.5l3-1 4 1.3M21.5 7.5l-3-1-4.2 1.2a2 2 0 0 0-1 .7L10 12.2a1.5 1.5 0 0 0 2.2 2l2-1.9M2.5 15l2.3.4 4 3.3a1.6 1.6 0 0 0 2.2-.2M21.5 15l-2.3.4-2.4 2.3M14.2 12.3l3 3a1.4 1.4 0 0 1-2 2l-.6-.6M14.6 16.7a1.4 1.4 0 0 1-2 2l-1.4-1.3"/>',
  undo: '<path d="M8.5 4.5L4 9l4.5 4.5M4 9h10a5.5 5.5 0 0 1 0 11H9.5"/>',
  heart: '<path d="M12 20s-8-4.7-8-10.4A4.4 4.4 0 0 1 12 7a4.4 4.4 0 0 1 8 2.6C20 15.3 12 20 12 20z"/>',
  compass: '<circle cx="12" cy="12" r="8.5"/><path d="M15.6 8.4l-2.1 5.1-5.1 2.1 2.1-5.1z"/>',
  scroll: '<path d="M7 3.5h10A1.5 1.5 0 0 1 18.5 5v14a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5zM9 8h6M9 12h6M9 16h3.5"/>',
  message: '<path d="M20 12.2a7.6 7.6 0 0 1-11.2 6.7L4 20.4l1.5-4.6A7.6 7.6 0 1 1 20 12.2zM9.8 12.2h5"/>',
  anchor: '<circle cx="12" cy="5.5" r="2"/><path d="M12 7.5v13M8.5 11h7M4.5 13.5a7.5 7.5 0 0 0 15 0"/>',
  shield: '<path d="M12 3.5l7 2.5v5.5c0 4.4-2.9 7.6-7 9-4.1-1.4-7-4.6-7-9V6zM9 12l2.2 2.2 4-4.4"/>',
  calendar: '<rect x="4" y="5.5" width="16" height="15" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4M13.5 15.5h3"/>',
  flame: '<path d="M12.5 3.5c.3 3.4 5 5.3 5 10.3a5.5 5.5 0 0 1-11 0c0-2.2 1-3.7 2.3-4.8.1 1.7.8 2.7 1.9 3.1-.4-3.3.3-6.3 1.8-8.6z"/>',
  megaphone: '<path d="M4 10v4a1 1 0 0 0 1 1h2.5l8.5 4.5v-15L7.5 9H5a1 1 0 0 0-1 1zM19 9.5a3.6 3.6 0 0 1 0 5M8 15l1 4.5h2.5"/>',
  question: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.7a2.5 2.5 0 0 1 4.9.8c0 1.7-2.5 2.1-2.5 3.7M12 17v.2"/>',
  refresh: '<path d="M20 4.5v5h-5M4 19.5v-5h5M19.3 9.5A7.7 7.7 0 0 0 5.6 8.3M4.7 14.5a7.7 7.7 0 0 0 13.7 1.2"/>',
  waves: '<path d="M3 7.5c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0M3 12c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0M3 16.5c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5V5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>',
};
const awardIcon = (key) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${AWARD_ICON[key] ?? AWARD_ICON.crown}</svg>`;

function cardAwards(v, o) {
  const aw = computeAwards(v);
  const shown = aw.awards;
  const earnedShown = shown.filter((a) => a.earned).length;
  const sub = `${aw.earned_count} of ${aw.pool_size} unlocked${aw.earned_count > earnedShown ? ` · top ${earnedShown} shown` : ''}`;
  return `<article class="aw-card c-awards" aria-label="Your ${finite(v.year)} awards">
<h2>Your ${finite(v.year)}<br>awards</h2>
<p class="sub">${sub}</p>
<ol class="awards">
${shown.map((a) => `<li${a.earned ? '' : ' class="near"'}>${awardIcon(a.icon)}<b>${fit(esc(a.title), 250)}</b><span>${fit(`${a.earned ? '' : 'Not yet · '}${esc(a.detail)}`, 250)}</span></li>`).join('\n')}
</ol>
${sig(v, o)}
</article>`;
}

// ═════════════════════════════ CARD 11: survival odds and the agent roast ═════════════════════════════
/** A dry default roast built from the numbers alone, used until an agent-written one is injected or pasted. */
export function defaultRoast(v) {
  const T = v.totals;
  const t = talkOf(v);
  const m = v.compass.metrics;
  const hits = swearsByLang(v);
  const hours = v.peak_chaos.hourly_prompts_local ?? [];
  const peakHour = hours.indexOf(Math.max(...hours, 0));
  const lead = isEst(v)
    ? `About ${int(v.web.messages)} messages`
    : v.web
      ? `${int(v.web.messages)} messages`
      : T.subagents_spawned > 0 ? `${int(T.subagents_spawned)} subagents` : `${int(T.tool_calls)} tool calls`;
  const pleases = isEst(v) ? `${int(t.polite_prompts)} polite ${plural(t.polite_prompts, 'one')}` : `${int(t.please_prompts)} ${plural(t.please_prompts, 'please', 'pleases')}`;
  const first = `${lead}, ${m.median_prompt_chars ? `${int(m.median_prompt_chars)}-character prompts, ` : ''}${pleases} all year.`;
  let second;
  if (t.polite_prompts > t.impatient_prompts) second = `You thank a language model more often than you correct it`;
  else if (t.impatient_prompts >= 5 * Math.max(t.polite_prompts, 1)) second = `You treat frontier models like unpaid interns at ${hour12(Math.max(peakHour, 0))}`;
  else second = `${int(t.impatient_prompts)} demands against ${int(t.polite_prompts)} polite prompts`;
  let tail;
  const jar = v.swear_jar;
  if (!hits.length) tail = ', and never once swore at one.';
  else if ((jar.total_occurrences ?? 0) >= 50) tail = `, with a swear every ${int(jar.one_every_n_prompts)} prompts.`;
  else if (hits.length === 1) tail = `, and somehow only swear in ${{ en: 'English', es: 'Spanish', fr: 'French', de: 'German', pt: 'Portuguese', it: 'Italian' }[hits[0].lang] ?? 'one language'}.`;
  else tail = `, and swear in ${hits.length} languages.`;
  return `${first} ${second}${tail}`;
}

function cardOdds(v, o) {
  const so = v.survival_odds;
  const t = talkOf(v);
  const verdict = so.verdict.replace(/"([^"]*)"/g, '“$1”');
  const vd = verdict.match(/^(.*\.)\s+([^.]+\.)$/);
  const agent = o.roast ?? v.agent ?? null;
  const quote = agent ? agent.roast.join(' ') : defaultRoast(v);
  const est = isEst(v);
  const note = est
    ? agent ? `Written by ${esc(v.web.source)} from its memory of your chats` : `Computed from ${esc(v.web.source)}'s estimates`
    : agent ? 'Written locally by your own agent · GitHub Skill' : 'Computed from your numbers · no model involved';
  const strip = est
    ? `<div><dd>~${int(v.web.messages)}</dd><dt>messages recalled</dt></div>
<div><dd>0</dd><dt>quotes exported</dt></div>
<div><dd>0</dd><dt>uploads</dt></div>`
    : `<div><dd>${int(t.prompts_audited)}</dd><dt>prompts audited</dt></div>
<div><dd>0</dd><dt>quotes exported</dt></div>
<div><dd>100%</dd><dt>local</dt></div>`;
  return `<article class="aw-card c-odds" aria-label="AI uprising survival odds and agent roast">
<h2>AI uprising<br>survival odds</h2>
<p class="mega">${fit(`${finite(so.odds_pct)}%`, 300)}</p>
<p class="verdict">${fit(vd ? `${esc(vd[1])} <em>${esc(vd[2])}</em>` : esc(verdict), 304)}</p>
<section class="roast">
<h3>Agent roast</h3>
<p class="note">${note}</p>
<div class="quote"><blockquote data-fit-box>${agent ? `<b>${esc(agent.archetype)}.</b> ` : ''}“${esc(quote)}”</blockquote></div>
</section>
<dl class="strip">
${strip}
</dl>
${sig(v, o)}
</article>`;
}

// ═════════════════════════════ CARD 12: the big summary ═════════════════════════════
function cardSummary(v, o) {
  const key = COMPASS_KEYS.includes(o.compass) ? o.compass : 'command';
  const def = COMPASSES[key];
  const c = v.compass[key];
  const T = v.totals;
  const web = v.web;
  const t = talkOf(v);
  const ratio = ratioOf(v);
  const pk = v.peak_chaos;
  const hits = swearsByLang(v);
  const swearCount = v.swear_jar?.total_occurrences ?? 0;
  const models = v.models.slice(0, 5);
  const provs = v.providers.slice(0, 6);
  const provColour = (i) => (provs.length >= 4 && i === provs.length - 1 ? 'var(--p-last)' : `var(--p${i})`);
  const peakLine = pk.busiest_token_day
    ? `<li><span><b>${day(pk.busiest_token_day.date)}</b> peak day</span><span><b>${tok(pk.busiest_token_day.tokens)}</b> tokens</span></li>`
    : pk.busiest_prompt_day ? `<li><span><b>${day(pk.busiest_prompt_day.date)}</b> peak day</span><span><b>${int(pk.busiest_prompt_day.prompts)}</b> prompts</span></li>` : '';
  const est = isEst(v);
  const hour = peakHourOf(v);
  const work = est
    ? `<span><b>${Math.round(pk.night_owl_pct_22_06 ?? 0)}%</b> after 10 PM</span><span><b>${int(v.reflexes?.apologies_count ?? 0)}</b> ${plural(v.reflexes?.apologies_count ?? 0, 'apology', 'apologies')}</span>`
    : web
    ? `<span><b>${int(web.conversations)}</b> ${plural(web.conversations, 'conversation')}</span><span><b>${compact(web.words_typed)}</b> words typed</span>`
    : `<span><b>${int(T.subagents_spawned)}</b> ${plural(T.subagents_spawned, 'subagent')}</span><span>${T.agent_run_hours > 0 ? `<b>${int(T.agent_run_hours)}h</b> agent runtime` : `<b>${int(T.sessions)}</b> ${plural(T.sessions, 'session')}`}</span>`;
  const swearTail = hits.length > 1 ? hits.slice(0, 3).map((l) => l.lang.toUpperCase()).join(' ') : hits.length === 1 && hits[0].lang !== 'en' ? hits[0].lang.toUpperCase() : '0 ES';
  const topics = est ? web.topics.slice(0, models.length ? 4 : 5) : [];
  const topicBlock = `<div>
<h3>Top topics</h3>
<ol class="rank">
${topics.map((t, i) => `<li><i>${i + 1}</i><b>${esc(t)}</b><span></span></li>`).join('\n')}
</ol>
</div>`;
  const left = est && !models.length
    ? topics.length ? topicBlock : ''
    : models.length
    ? `<div>
<h3>Top models</h3>
<ol class="rank">
${models.map((m, i) => `<li><i>${i + 1}</i><b>${esc(m.display_name)}</b><span>${web ? `${m.share_pct.toFixed(0)}%` : tok(m.total_tokens)}</span></li>`).join('\n')}
</ol>
</div>`
    : `<div>
<h3>Busiest months</h3>
<ol class="rank">
${[...v.eras.months].sort((a, b) => (b.messages ?? b.total_tokens) - (a.messages ?? a.total_tokens)).slice(0, 5).map((m, i) => `<li><i>${i + 1}</i><b>${esc(m.label)}</b><span>${web ? int(m.messages) : tok(m.total_tokens)}</span></li>`).join('\n')}
</ol>
</div>`;
  return `<article class="aw-card c-summary" aria-label="LLM Wrapped ${finite(v.year)} summary">
<header class="top"><h2>${finite(v.year)} in AI</h2><p>${periodLine(v)} · ${est ? `${esc(web.source)}, from chat memory` : web ? `${esc(web.source)} export` : `${finite(T.providers)} ${plural(T.providers, 'provider')} · ${finite(T.models_used)} ${plural(T.models_used, 'model')}`}</p></header>
<section class="hero">
<div><p class="mega">${fit(est ? `~${compact(web.messages)}` : web ? compact(web.messages) : tok(T.total_tokens), 340)}</p><p class="cap">${est ? 'messages, estimated' : web ? 'messages exchanged' : 'tokens processed'}</p></div>
<dl class="side">
<div><dd>${est ? (hour == null ? int(v.models.length) : clock(hour)) : web ? compact(web.words_typed) : `$${int(T.est_api_cost_usd)}`}</dd><dt>${est ? (hour == null ? plural(v.models.length, 'model named', 'models named') : 'peak hour') : web ? 'words typed' : 'list API value'}</dt></div>
<div><dd>${est ? '~' : ''}${int(T.active_days)}</dd><dt>active days</dt></div>
</dl>
</section>
<section class="mid">
<div class="col left">
${left}
${est && models.length && topics.length ? topicBlock : `<div>
<h3>${web ? 'Source' : 'Providers'}</h3>
<div class="pbar" role="img" aria-label="${esc(provs.map((p) => `${p.label} ${p.share_pct.toFixed(1)}%`).join(', '))}">${provs.map((p, i) => `<i style="flex:${Math.max(p.share_pct, 0.5).toFixed(2)};background:${provColour(i)}"></i>`).join('')}</div>
<ul class="pkey">
${provs.slice(0, 5).map((p, i) => `<li><i style="background:${provColour(i)}"></i><b>${esc(p.label)}</b><span>${p.share_pct.toFixed(1)}%</span></li>`).join('\n')}
</ul>
</div>`}
</div>
<div class="rule"></div>
<div class="col right">
${compassSvg({ S: 172, side: 19, capH: 18, labels: def.short, pt: { x: c.x, y: c.y }, labelSize: 10.5 })}
<p class="who"><b>${fit(esc(c.archetype), 212)}</b><span>${coords({ x: c.x, y: c.y })}</span></p>
<ul class="facts">
<li>${work}</li>
<li><span><b class="hot">${ratio.text}</b> ${ratio.short}</span><span>${est ? `<b>${int(t.polite_prompts)}</b> polite` : `<b>${int(t.please_prompts)}</b> please`}</span></li>
${peakLine}
<li><span>${est && !v.compass.metrics.median_prompt_chars ? `<b>${int(v.models.length)}</b> ${plural(v.models.length, 'model')} named` : `<b>${int(v.compass.metrics.median_prompt_chars)}</b> chars median`}</span><span><b>${int(swearCount)}</b> ${plural(swearCount, 'swear')} · ${esc(swearTail)}</span></li>
</ul>
</div>
</section>
${sig(v, o, 330)}
</article>`;
}

// ───────────────────────────── public API ─────────────────────────────
const RENDERERS = { receipt: cardReceipt, eras: cardEras, reflexes: cardReflexes, talk: cardTalk, peak: cardPeak, rhythm: cardRhythm, economy: cardEconomy, units: cardUnits, compass: cardCompass, awards: cardAwards, odds: cardOdds, summary: cardSummary };

/**
 * @param {string} id      one of CARDS[].id
 * @param {object} view    unpackShare(...) output
 * @param {{theme?: 'light'|'dark', compass?: 'command'|'vibe'|'stack', handle?: string|null, roast?: {archetype: string, roast: string[]}|null}} [options]
 */
export function renderCard(id, view, options = {}) {
  const render = RENDERERS[id];
  if (!render) throw new Error(`unknown card "${id}"`);
  const theme = options.theme === 'dark' ? 'dark' : 'light';
  return render(view, options).replace('class="aw-card ', `class="aw-card ${theme} `);
}

export function cardSize(id) {
  return SIZES[CARDS.find((c) => c.id === id)?.size ?? 'portrait'];
}

/**
 * Browser only: shrink the auto-fit texts of one rendered card until they fit their slot.
 * `data-fit="<px>"` is a single line with a maximum width; `data-fit-box` must fit its parent's height.
 */
export function fitCard(root) {
  for (const el of root.querySelectorAll('[data-fit]')) {
    el.style.fontSize = '';
    const max = Number(el.dataset.fit);
    for (let i = 0; i < 4 && el.offsetWidth > max; i++) {
      const size = parseFloat(getComputedStyle(el).fontSize);
      el.style.fontSize = `${Math.floor(size * (max / el.offsetWidth) * 100) / 100}px`;
    }
  }
  for (const el of root.querySelectorAll('[data-fit-box]')) {
    el.style.fontSize = '';
    const box = el.parentElement;
    let size = parseFloat(getComputedStyle(el).fontSize);
    while (el.offsetHeight > box.clientHeight && size > 11) {
      size -= 0.5;
      el.style.fontSize = `${size}px`;
    }
  }
}

// ───────────────────────────── styles ─────────────────────────────
/** Everything a card needs to look right, scoped under .aw-card. Fonts are declared by the host page or inlined by the exporter. */
export const CARD_CSS = `
.aw-card{--paper:#F6F4EE;--ink:#182952;--muted:#5A6782;--accent:#B8422B;--hair:rgba(24,41,82,.14);
--q0:#F2CFC2;--q1:#CEDBF0;--q2:#CFE2D4;--q3:#EFE0AE;--grid:rgba(24,41,82,.13);--axis:#182952;--halo:rgba(24,41,82,.14);
--band:#EFE0AE;--s0:#182952;--s1:#B8422B;--s2:#3B7A57;--s3:#C98B27;--s4:#6B84B8;--other:#BEB9AD;
--h0:rgba(24,41,82,.09);--h1:#BCD3C3;--h2:#86A9A3;--h3:#4A6A93;--h4:#182952;
--p0:#182952;--p1:#B8422B;--p2:#5F8A70;--p3:#C98B27;--p4:#6B84B8;--p-last:#A8A195;--bar2:rgba(24,41,82,.3)}
.aw-card.dark{--paper:#18191C;--ink:#F3EFE6;--muted:#96948D;--accent:#DF7862;--hair:rgba(243,239,230,.12);
--q0:rgba(223,120,98,.22);--q1:rgba(140,170,220,.18);--q2:rgba(135,190,155,.18);--q3:rgba(220,195,120,.18);--grid:rgba(243,239,230,.07);--axis:rgba(243,239,230,.5);--halo:rgba(243,239,230,.16);
--band:rgba(220,195,120,.15);--s0:#E9E4D8;--s1:#DF7862;--s2:#86B596;--s3:#D2A857;--s4:#8FA6D6;--other:#5C5B57;
--h0:rgba(243,239,230,.08);--h1:#33463C;--h2:#57806A;--h3:#9CC3AB;--h4:#F3EFE6;
--p0:#F3EFE6;--p1:#DF7862;--p2:#86B596;--p3:#D2A857;--p4:#8FA6D6;--p-last:#6F6E69;--bar2:rgba(243,239,230,.28)}
.aw-card,.aw-card *{box-sizing:border-box}
.aw-card{position:relative;width:348px;height:590px;border-radius:14px;overflow:hidden;padding:24px 22px 15px;display:flex;flex-direction:column;background:var(--paper);color:var(--ink);font-family:'Archivo','Helvetica Neue',Arial,sans-serif;font-size:16px;line-height:1.2;font-weight:400;font-style:normal;text-align:left;letter-spacing:normal;-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision;font-variant-numeric:lining-nums;-webkit-text-size-adjust:100%;text-size-adjust:100%}
.aw-card p,.aw-card h2,.aw-card h3,.aw-card dl,.aw-card dd,.aw-card dt,.aw-card ol,.aw-card ul,.aw-card blockquote,.aw-card table,.aw-card hr,.aw-card header,.aw-card footer,.aw-card section{margin:0;padding:0}
.aw-card ol,.aw-card ul{list-style:none}
.aw-card i,.aw-card em{font-style:normal}
.aw-card b{font-weight:800}
.aw-card svg text{font-family:inherit}
.aw-card ::selection{background:var(--ink);color:var(--paper)}
.aw-card .fit{display:inline-block;white-space:nowrap;vertical-align:top}
.aw-card>h2{font-size:33px;line-height:1.02;font-weight:800;font-stretch:114%;letter-spacing:-.022em;white-space:nowrap}
.aw-card .sub{margin-top:9px;font-size:12px;line-height:1.2;font-weight:500;color:var(--muted)}
.aw-card .mega{margin-left:-3px;line-height:.76;font-weight:800;font-stretch:96%;letter-spacing:-.035em;white-space:nowrap}
.aw-card .mega .fit{line-height:.76}
.aw-card .mega-cap{font-size:13.5px;line-height:1.36;font-weight:500;color:var(--muted)}
.aw-card .sig{margin-top:auto;padding-top:10px;display:flex;justify-content:space-between;align-items:baseline;border-top:1px solid var(--hair);font-size:11px;line-height:1.2;font-weight:600}
.aw-card .sig code{font-family:'Martian Mono',ui-monospace,monospace;font-stretch:87.5%;font-size:10.5px;font-weight:500}
.aw-card .arr{display:inline-block;width:14px;height:8.75px;margin:0 2px;vertical-align:.5px}

.aw-card .spec{margin-top:auto;margin-bottom:6px}
.aw-card .spec li{display:flex;justify-content:space-between;align-items:baseline;column-gap:12px;border-top:1px solid var(--hair);padding:12px 0 13px}
.aw-card .spec b{font-size:21px;line-height:1.05;font-weight:800;font-stretch:112%;letter-spacing:-.016em;white-space:nowrap;font-variant-numeric:lining-nums tabular-nums}
.aw-card .spec span{font-size:12.5px;line-height:1.3;font-weight:500;color:var(--muted);text-align:right}

.aw-card.c-receipt{background:#1B1C20;padding:0;align-items:center;justify-content:center}
.aw-card.c-receipt ::selection{background:#1B1A17;color:#F6F2E7}
.aw-card .paper-wrap{transform:rotate(-1deg);filter:drop-shadow(0 16px 20px rgba(0,0,0,.5))}
.aw-card .paper{position:relative;width:${PAPER_W}px;padding:25px 19px 22px;background:#F6F2E7;color:#1B1A17;font-family:'Martian Mono',ui-monospace,monospace;font-stretch:76%;font-size:12px;line-height:1.42;font-variant-numeric:tabular-nums}
.aw-card .paper h2{font-size:17px;line-height:1.42;font-weight:700;text-align:center;text-transform:uppercase;letter-spacing:.01em;margin-bottom:5px}
.aw-card .r-center{text-align:center}
.aw-card .paper hr{border:0;border-top:1px dashed rgba(27,26,23,.6);margin:8px 0}
.aw-card .paper table{width:100%;border-collapse:collapse;border-spacing:0;font:inherit}
.aw-card .paper th,.aw-card .paper td{padding:0;font-weight:400;text-align:right}
.aw-card .paper th:first-child{text-align:left}
.aw-card .paper thead th{font-weight:600;text-transform:uppercase;padding-bottom:3px}
.aw-card .paper tbody th{font-weight:600}
.aw-card .paper td:last-child,.aw-card .paper thead th:last-child{width:70px}
.aw-card .totals div{display:flex;justify-content:space-between;align-items:baseline}
.aw-card .totals dt{text-transform:uppercase}
.aw-card .totals dd{font-weight:600}
.aw-card .totals .grand{margin:2px 0}
.aw-card .totals .grand dt{font-weight:700;font-size:13px}
.aw-card .totals .grand dd{font-size:22px;line-height:1.2;font-weight:700;font-stretch:75%}
.aw-card .stamp{margin:11px 0;text-align:center}
.aw-card .stamp span{display:inline-block;transform:rotate(-7deg);padding:7px 13px 6px;border:2px solid #C9281C;outline:1px solid #C9281C;outline-offset:2px;border-radius:5px;color:#C9281C;font-family:'Archivo',sans-serif;font-size:13.5px;line-height:1.08;font-weight:800;font-stretch:122%;letter-spacing:.05em;text-transform:uppercase;mix-blend-mode:multiply}
.aw-card .barcode{display:block;width:216px;height:34px;margin:0 auto;fill:#1B1A17}
.aw-card .r-num{margin-top:3px;letter-spacing:.14em}
.aw-card .r-foot{margin-top:6px;font-weight:500}

.aw-card .eras{display:block;margin-top:14px}
.aw-card .legend{margin-top:11px;display:grid;grid-template-columns:auto auto auto;justify-content:space-between;row-gap:6px;font-size:11.5px;line-height:1.2;font-weight:500}
.aw-card .legend li{display:flex;align-items:center;column-gap:6px;white-space:nowrap}
.aw-card .legend i{width:9px;height:9px;border-radius:2px;flex:none}
.aw-card .stat{margin-top:auto;font-size:18.5px;line-height:1.1;font-weight:800;font-stretch:112%;letter-spacing:-.018em;white-space:nowrap}
.aw-card .stat-cap{margin:6px 0 15px;font-size:12.5px;line-height:1.3;font-weight:500;color:var(--muted)}
.aw-card.c-eras .sig{margin-top:0}
.aw-card .mix{margin-top:24px}
.aw-card .mix li{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:12px;align-items:baseline;padding-bottom:13px}
.aw-card .mix b{font-size:15px;line-height:1.2;font-weight:800;font-stretch:104%;letter-spacing:-.008em;white-space:nowrap;overflow:hidden}
.aw-card .mix span{font-size:13px;line-height:1.2;font-weight:600;color:var(--muted);font-variant-numeric:lining-nums tabular-nums}
.aw-card .mix i{grid-column:1/-1;display:block;height:6px;margin-top:6px;border-radius:1.5px;background:var(--h0)}
.aw-card .mix u{display:block;height:100%;border-radius:1.5px;text-decoration:none}
.aw-card.c-mix h3{margin-top:12px;font-size:14px;line-height:1.2;font-weight:800;font-stretch:110%;letter-spacing:-.006em}
.aw-card .mix+h3{margin-top:9px}
.aw-card .topics{margin-top:8px}
.aw-card .topics li{display:grid;grid-template-columns:11px minmax(0,1fr);column-gap:9px;align-items:baseline;padding:6px 0 7px;border-top:1px solid var(--hair);font-size:13.5px;line-height:1.2;font-weight:600}
.aw-card .topics i{font-size:12.5px;font-weight:500;color:var(--muted)}
.aw-card .topics span{white-space:nowrap;overflow:hidden}
.aw-card.c-mix .mega{margin-top:30px;font-size:112px}
.aw-card.c-mix .mega-cap{margin-top:16px}

.aw-card.c-reflex .mega{margin-top:30px;font-size:104px}
.aw-card .times{margin-top:27px;display:flex;align-items:baseline;column-gap:8px}
.aw-card .times b{font-size:21px;line-height:1;font-weight:800;font-stretch:108%;letter-spacing:-.016em;color:var(--accent);white-space:nowrap}
.aw-card .times span{font-size:14px;line-height:1;font-weight:500;color:var(--muted);white-space:nowrap}
.aw-card .runners{margin-top:10px;font-size:12.5px;line-height:1.5;font-weight:500;color:var(--muted);text-wrap:balance}
.aw-card .runners b{font-weight:800;color:var(--ink);white-space:nowrap}
.aw-card.c-reflex .sig{margin-top:0}

.aw-card .duel{margin-top:24px;display:grid;grid-template-columns:1fr 1fr}
.aw-card .side{min-width:0;padding-right:18px}
.aw-card .side+.side{padding:0 0 0 18px;border-left:1px solid var(--hair)}
.aw-card .big{margin-left:-2px;font-size:72px;line-height:.78;font-weight:800;font-stretch:92%;letter-spacing:-.035em;white-space:nowrap}
.aw-card .big .fit{line-height:.78}
.aw-card .hot .big{color:var(--accent)}
.aw-card .lab{margin-top:12px;font-size:13.5px;line-height:1.2;font-weight:800;font-stretch:104%;letter-spacing:-.006em;white-space:nowrap}
.aw-card .words{margin-top:6px;min-height:60px;font-size:12.5px;line-height:1.2;font-weight:500;color:var(--muted);font-variant-numeric:lining-nums tabular-nums}
.aw-card .words li{padding:2.5px 0}
.aw-card .words b{display:inline-block;min-width:19px;margin-right:2px;font-weight:800;color:var(--ink)}
.aw-card .hot .words b,.aw-card .side+.side .words b{min-width:27px}
.aw-card .band{margin:16px -22px 0;padding:11px 22px 12px;display:grid;grid-template-columns:1.32fr 1fr 1fr .9fr;column-gap:10px;background:var(--band)}
.aw-card .band dd{font-size:23px;line-height:1;font-weight:800;font-stretch:108%;letter-spacing:-.02em;white-space:nowrap}
.aw-card .band dt{margin-top:4px;font-size:11.5px;line-height:1.2;font-weight:600}
.aw-card .jar-wrap{margin-top:auto}
.aw-card .jar-head{display:flex;justify-content:space-between;align-items:baseline;column-gap:12px}
.aw-card .jar-wrap h3{font-size:14px;line-height:1.2;font-weight:800;font-stretch:110%;letter-spacing:-.006em;white-space:nowrap}
.aw-card .jar-head p{font-size:12px;line-height:1.2;font-weight:500;color:var(--muted);white-space:nowrap}
.aw-card .jar-head p b{font-weight:800;color:var(--ink)}
.aw-card .jar{margin:8px 0 4px}
.aw-card .jar li{display:grid;grid-template-columns:22px minmax(0,1fr) minmax(24px,auto);column-gap:10px;align-items:baseline;padding:8px 0 9px;border-top:1px solid var(--hair);font-size:12px;line-height:1.36;font-weight:500}
.aw-card .jar .wide{grid-template-columns:auto minmax(0,1fr) minmax(24px,auto)}
.aw-card .jar i{font-size:11px;font-weight:700;letter-spacing:.08em;white-space:nowrap}
.aw-card .jar span{color:var(--muted)}
.aw-card .jar b{font-size:15px;line-height:1;font-weight:800;text-align:right;font-variant-numeric:lining-nums tabular-nums}
.aw-card .jar b.nil{color:var(--muted)}
.aw-card .jar.tight li{padding:7px 0 8px}
.aw-card .jar.tight span{white-space:nowrap;overflow:hidden;text-overflow:clip}
.aw-card .spot{margin-top:9px;display:flex;justify-content:space-between;align-items:flex-end;column-gap:12px}
.aw-card .spot-word{font-size:32px;line-height:1;font-weight:800;font-stretch:104%;letter-spacing:-.025em;color:var(--accent);white-space:nowrap}
.aw-card .spot-cap{font-size:12px;line-height:1.3;font-weight:600;text-align:right;white-space:nowrap}
.aw-card.c-talk .sig{margin-top:0}

.aw-card.c-peak .mega{margin-top:28px;font-size:120px;color:var(--accent)}
.aw-card.c-peak .mega-cap{margin-top:16px;white-space:nowrap}
.aw-card .year{margin-top:20px}
.aw-card .heat{display:block}
.aw-card .heat-cap{margin-top:6px;font-size:12px;line-height:1.3;font-weight:600;white-space:nowrap}
.aw-card .rows{margin-top:auto;margin-bottom:2px}
.aw-card .rows li{border-top:1px solid var(--hair);padding:11px 0 12px}
.aw-card .rows b{display:block;font-size:21px;line-height:1.05;font-weight:800;font-stretch:112%;letter-spacing:-.016em;white-space:nowrap;font-variant-numeric:lining-nums tabular-nums}
.aw-card .rows li>span{display:block;margin-top:4px;font-size:12.5px;line-height:1.3;font-weight:500;color:var(--muted)}
.aw-card .rows .with-chart{display:grid;grid-template-columns:auto 1fr;align-items:start}
.aw-card .rows .with-chart>span{grid-column:1/-1;margin-top:5px}
.aw-card .hist{display:block;justify-self:end}
.aw-card.c-peak .sig{margin-top:0}

.aw-card .week{display:block;margin-top:18px}
.aw-card .tod{display:flex;gap:2px;height:10px;margin-top:20px}
.aw-card .tod i{display:block;min-width:4px;border-radius:1.5px;background:var(--ink)}
.aw-card .tod i.hot{background:var(--accent)}
.aw-card .tod-key{margin-top:10px;display:grid;grid-template-columns:repeat(4,1fr);column-gap:8px}
.aw-card .tod-key.two{grid-template-columns:repeat(2,1fr)}
.aw-card .tod-key dd{font-size:17px;line-height:1.1;font-weight:800;font-stretch:106%;letter-spacing:-.014em;font-variant-numeric:lining-nums tabular-nums}
.aw-card .tod-key .hot dd{color:var(--accent)}
.aw-card .tod-key dt{margin-top:3px;font-size:12px;line-height:1.25;font-weight:600}
.aw-card .tod-key dt span{display:block;font-weight:500;color:var(--muted);font-variant-numeric:lining-nums tabular-nums}
.aw-card.c-rhythm .mega{margin-top:28px;font-size:112px}
.aw-card.c-rhythm .mega-cap{margin-top:16px}
.aw-card.c-rhythm .mega-cap+.tod{margin-top:26px}
.aw-card.c-rhythm .stat{padding-top:13px;border-top:1px solid var(--hair)}
.aw-card.c-rhythm .sig{margin-top:0}

.aw-card.c-economy .mega{margin-top:28px;font-size:104px}
.aw-card.c-economy .mega em{color:var(--accent)}
.aw-card.c-economy .mega-cap{margin-top:16px;white-space:nowrap}
.aw-card .versus{margin-top:22px}
.aw-card .versus li{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:12px;align-items:baseline}
.aw-card .versus li+li{margin-top:13px}
.aw-card .versus li>b{font-size:15px;line-height:1.2;font-weight:800;font-stretch:108%;letter-spacing:-.01em}
.aw-card .versus span{font-size:12.5px;line-height:1.2;font-weight:500;color:var(--muted);text-align:right;white-space:nowrap;font-variant-numeric:lining-nums tabular-nums}
.aw-card .versus span b{font-weight:800;color:var(--ink)}
.aw-card .versus i{grid-column:1/-1;display:block;height:8px;margin-top:7px;border-radius:1.5px;background:var(--h0)}
.aw-card .versus u{display:block;height:100%;min-width:2px;border-radius:1.5px;background:var(--ink);text-decoration:none}
.aw-card .versus .hot u{background:var(--accent)}
.aw-card.c-economy .ledger{margin-top:auto}
.aw-card.c-economy .stat{margin-top:0;padding:13px 0 15px;border-top:1px solid var(--hair)}
.aw-card.c-economy .ledger+.stat{margin-top:0}
.aw-card.c-economy .versus+.stat{margin-top:auto}
.aw-card.c-economy .sig{margin-top:0}

.aw-card.c-units .mega{margin-top:28px;font-size:112px;color:var(--accent)}
.aw-card.c-units .mega small{font-size:.36em;font-weight:800;font-stretch:108%;letter-spacing:-.02em}
.aw-card.c-units .mega-cap{margin-top:16px}
.aw-card.c-units .rows li{padding:9px 0 10px}
.aw-card.c-units .sig{margin-top:0}

.aw-card .awards{flex:1 1 auto;min-height:0;margin-top:20px;display:flex;flex-direction:column}
.aw-card .awards li{flex:1 1 0;min-height:0;display:grid;grid-template-columns:34px minmax(0,1fr);column-gap:16px;align-content:center;border-top:1px solid var(--hair)}
.aw-card .awards svg{grid-row:1/span 2;align-self:center;width:34px;height:34px}
.aw-card .awards b{font-size:20px;line-height:1.1;font-weight:800;font-stretch:110%;letter-spacing:-.018em;white-space:nowrap}
.aw-card .awards li>span{margin-top:5px;font-size:12.5px;line-height:1.25;font-weight:500;color:var(--muted);white-space:nowrap;font-variant-numeric:lining-nums tabular-nums}
.aw-card .awards .near svg,.aw-card .awards .near b{color:var(--muted)}
.aw-card.c-awards .sig{margin-top:0}

.aw-card .compass{display:block;margin:15px auto 0}
.aw-card.c-compass .sub{color:var(--ink)}
.aw-card .traits{margin-top:15px;display:grid;grid-template-columns:1fr 1fr;column-gap:16px}
.aw-card .traits div{display:grid;grid-template-columns:18px minmax(0,1fr);column-gap:9px;align-items:center;padding:7px 0;border-top:1px solid var(--hair)}
.aw-card .traits svg{width:18px;height:18px;grid-row:1/span 2}
.aw-card .traits dt{font-size:11px;font-weight:500;line-height:1.15}
.aw-card .traits dd{font-size:13px;font-weight:800;font-stretch:94%;line-height:1.2;white-space:nowrap}
.aw-card .traits dd span{font-weight:500}
.aw-card .split{margin-top:14px}
.aw-card .split p{display:flex;justify-content:space-between;align-items:baseline;font-size:11.5px;font-weight:500;line-height:1.2}
.aw-card .split b{font-size:13.5px;font-weight:800;font-stretch:108%;letter-spacing:-.01em}
.aw-card .bar{display:flex;gap:2px;height:9px;margin-top:6px}
.aw-card .bar i{display:block;background:var(--ink);border-radius:1.5px;min-width:6px}
.aw-card .bar i+i{background:var(--bar2)}
.aw-card dl.facts{margin-top:13px;display:grid;grid-template-columns:1fr 1fr;column-gap:16px}
.aw-card dl.facts div{padding:6px 0 7px;border-top:1px solid var(--hair)}
.aw-card dl.facts dt{font-size:11px;font-weight:500;line-height:1.15}
.aw-card dl.facts dd{margin-top:1px;font-size:15px;font-weight:800;line-height:1.2;white-space:nowrap}
.aw-card .ledger{margin-top:15px}
.aw-card .ledger div{display:flex;justify-content:space-between;align-items:baseline;column-gap:12px;padding:8px 0 9px;border-top:1px solid var(--hair)}
.aw-card .ledger dt{font-size:12.5px;font-weight:500;line-height:1.2;white-space:nowrap}
.aw-card .ledger dd{font-size:15px;font-weight:800;font-stretch:104%;letter-spacing:-.008em;line-height:1.2;white-space:nowrap;font-variant-numeric:lining-nums tabular-nums}

.aw-card.c-odds .mega{margin-top:28px;font-size:124px}
.aw-card .verdict{margin-top:17px;font-size:14.5px;line-height:1.25;font-weight:700;letter-spacing:-.004em;white-space:nowrap}
.aw-card .verdict em{color:var(--accent)}
.aw-card .roast{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;margin-top:22px;padding-top:20px;border-top:1px solid var(--hair)}
.aw-card .roast h3{font-size:16px;line-height:1.15;font-weight:800;font-stretch:110%;letter-spacing:-.01em}
.aw-card .note{margin-top:4px;font-size:11.5px;line-height:1.25;font-weight:500;color:var(--muted)}
.aw-card .quote{flex:1 1 auto;min-height:0;margin:13px 0 12px;overflow:hidden}
.aw-card .roast blockquote{font-size:19px;line-height:1.3;font-weight:500;font-style:italic;letter-spacing:-.006em;text-wrap:pretty}
.aw-card .roast blockquote b{font-weight:800;font-style:normal}
.aw-card .strip{display:grid;grid-template-columns:1.25fr 1.15fr .8fr;border-top:1px solid var(--hair);padding:10px 0 12px}
.aw-card .strip dd{font-size:16px;line-height:1.1;font-weight:800;font-stretch:106%;letter-spacing:-.012em;font-variant-numeric:lining-nums tabular-nums}
.aw-card .strip dt{margin-top:2px;font-size:11.5px;line-height:1.2;font-weight:500;color:var(--muted);white-space:nowrap}
.aw-card.c-odds .sig{margin-top:0}

.aw-card.c-summary{width:540px;height:675px;padding:31px 32px 17px}
.aw-card .top{display:flex;justify-content:space-between;align-items:baseline;column-gap:16px}
.aw-card .top h2{font-size:27px;line-height:1;font-weight:800;font-stretch:114%;letter-spacing:-.022em;white-space:nowrap}
.aw-card .top p{font-size:13px;line-height:1.2;font-weight:500;color:var(--muted);white-space:nowrap}
.aw-card .hero{margin-top:34px;display:flex;justify-content:space-between;align-items:flex-end}
.aw-card.c-summary .mega{margin-left:-4px;font-size:100px}
.aw-card .cap{margin-top:15px;font-size:14px;line-height:1.25;font-weight:500;color:var(--muted)}
.aw-card dl.side{text-align:right;padding:0;border:0}
.aw-card dl.side div+div{margin-top:15px}
.aw-card dl.side dd{font-size:25px;line-height:1;font-weight:800;font-stretch:108%;letter-spacing:-.02em;white-space:nowrap}
.aw-card dl.side dt{margin-top:5px;font-size:13px;line-height:1.25;font-weight:500;color:var(--muted)}
.aw-card .mid{flex:1 1 auto;min-height:0;margin:22px 0 14px;padding-top:19px;border-top:1px solid var(--hair);display:grid;grid-template-columns:188px 1px minmax(0,1fr);column-gap:19px}
.aw-card .rule{background:var(--hair)}
.aw-card .col{display:flex;flex-direction:column;min-width:0}
.aw-card .col.left{justify-content:space-between}
.aw-card .mid h3{font-size:14px;line-height:1.2;font-weight:800;font-stretch:110%;letter-spacing:-.006em}
.aw-card .rank{margin-top:9px}
.aw-card .rank li{display:grid;grid-template-columns:11px minmax(0,1fr) auto;column-gap:8px;align-items:baseline;padding:7px 0 8px;border-top:1px solid var(--hair);font-size:14px;line-height:1.2;font-variant-numeric:lining-nums tabular-nums}
.aw-card .rank i{font-size:13px;font-weight:500;color:var(--muted)}
.aw-card .rank b{font-weight:700;font-stretch:97%;white-space:nowrap;overflow:hidden}
.aw-card .rank span{font-size:13.5px;font-weight:500;color:var(--muted)}
.aw-card .pbar{display:flex;gap:2px;height:8px;margin-top:11px}
.aw-card .pbar i{display:block;min-width:5px;border-radius:1.5px}
.aw-card .pkey{margin-top:8px;font-size:13px;line-height:1.2;font-variant-numeric:lining-nums tabular-nums}
.aw-card .pkey li{display:grid;grid-template-columns:11px minmax(0,1fr) auto;column-gap:8px;align-items:center;padding:3.5px 0}
.aw-card .pkey i{width:8px;height:8px;border-radius:2px}
.aw-card .pkey b{font-weight:600}
.aw-card .pkey span{font-weight:500;color:var(--muted)}
.aw-card.c-summary .compass{margin:-5px auto 0}
.aw-card .who{margin-top:9px;display:flex;justify-content:space-between;align-items:baseline;column-gap:10px}
.aw-card .who b{font-size:21px;line-height:1.1;font-weight:800;font-stretch:113%;letter-spacing:-.02em;white-space:nowrap}
.aw-card .who>span{font-size:13px;font-weight:500;color:var(--muted);white-space:nowrap;font-variant-numeric:lining-nums tabular-nums}
.aw-card ul.facts{margin-top:10px}
.aw-card ul.facts li{display:flex;justify-content:space-between;align-items:baseline;column-gap:10px;padding:6px 0 7px;border-top:1px solid var(--hair);font-size:13px;line-height:1.25;font-weight:500;color:var(--muted);white-space:nowrap;font-variant-numeric:lining-nums tabular-nums}
.aw-card ul.facts b{font-size:14px;font-weight:800;font-stretch:102%;letter-spacing:-.004em;color:var(--ink)}
.aw-card ul.facts b.hot{color:var(--accent)}
.aw-card.c-summary .sig{margin-top:0;padding-top:11px;font-size:13px}
.aw-card.c-summary .sig code{font-size:12px}
.aw-card.flat{border-radius:0}
`;
