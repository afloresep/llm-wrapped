// GENERATED from src/rhythm.mjs by scripts/sync-web.mjs. Do not edit: change the source and re-run.
// The weekly clock card: which weekdays and which hours the prompts land on.
// Pure ESM with no imports: the same file runs in Node and in the browser. Counts in, counts out.

const DAY_NAMES = [
  ['Monday', 'Mon'],
  ['Tuesday', 'Tue'],
  ['Wednesday', 'Wed'],
  ['Thursday', 'Thu'],
  ['Friday', 'Fri'],
  ['Saturday', 'Sat'],
  ['Sunday', 'Sun'],
];
export const WEEKDAY_SHORT = DAY_NAMES.map((d) => d[1]);

/** The four blocks of a day, in display order. `from` and `to` are inclusive local hours. */
export const TIME_BANDS = [
  { key: 'morning', label: 'Morning', range: '06:00–11:59', from: 6, to: 11 },
  { key: 'afternoon', label: 'Afternoon', range: '12:00–17:59', from: 12, to: 17 },
  { key: 'evening', label: 'Evening', range: '18:00–23:59', from: 18, to: 23 },
  { key: 'night', label: 'Night', range: '00:00–05:59', from: 0, to: 5 },
];

/** Every label rhythm_label can take. */
export const RHYTHM_LABELS = ['Daylight Grinder', 'Night Shift', 'Weekend Warrior', 'Evening Builder', '3 AM Regular', 'Always On'];

/** Cut points behind rhythm_label, in percent of activity. Checked in the order of rhythmLabel(). */
export const RHYTHM_RULES = {
  always_on_min_band_pct: 15, // no block of the day is quieter than this, the night included...
  always_on_max_band_pct: 40, // ...and none is louder than this
  three_am_night_pct: 18, // 00:00-05:59 holds this much
  weekend_pct: 33, // Sat + Sun hold this much (an even week is 28.6)
  night_shift_late_pct: 55, // evening + night hold this much...
  night_shift_night_pct: 8, // ...with a real share after midnight
  evening_pct: 40, // evening alone holds this much, or is the busiest block
};

/** Below this many timestamped events the percentages are flagged low_sample. */
export const LOW_SAMPLE = 24;

const r1 = (x) => Math.round(x * 10) / 10;
const pct = (a, b) => (b > 0 ? r1((100 * a) / b) : 0);
const count = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const sum = (a) => a.reduce((s, x) => s + x, 0);

/** Epoch ms from a number (ms, or seconds when small), a Date, or an ISO string. null when unreadable. */
function toMs(t) {
  if (t instanceof Date) t = t.getTime();
  else if (typeof t === 'string') t = Date.parse(t);
  if (typeof t !== 'number' || !Number.isFinite(t)) return null;
  return Math.abs(t) < 1e11 ? t * 1000 : t;
}

/** 24 non-negative numbers from an array or an { hour: count } object. null when there is nothing in it. */
function normalizeHours(h) {
  if (!h || typeof h !== 'object') return null;
  const out = new Array(24).fill(0);
  for (let i = 0; i < 24; i++) out[i] = count(h[i]);
  return sum(out) > 0 ? out : null;
}

/** 7 numbers, Monday first, from an array or an object keyed Mon..Sun / Monday..Sunday. */
function normalizeWeekdays(w) {
  if (!w || typeof w !== 'object') return null;
  let out;
  if (Array.isArray(w)) {
    out = DAY_NAMES.map((_, i) => count(w[i]));
  } else {
    const byKey = {};
    for (const [k, v] of Object.entries(w)) byKey[String(k).slice(0, 3).toLowerCase()] = count(v);
    out = DAY_NAMES.map(([, short]) => byKey[short.toLowerCase()] ?? 0);
  }
  return sum(out) > 0 ? out : null;
}

/**
 * Active days per weekday, read off the year heatmap (one digit per calendar day, '0' = inactive).
 * Every active day counts once: on real data this tracks the prompt split more closely than
 * weighting days by their level, because the level is a token quartile and not a prompt count.
 */
function weekdaysFromHeatmap(heatmap, year) {
  const levels = heatmap?.levels;
  const y = Number(heatmap?.year ?? year);
  if (typeof levels !== 'string' || !Number.isInteger(y)) return null;
  const first = (new Date(Date.UTC(y, 0, 1)).getUTCDay() + 6) % 7; // weekday of Jan 1, Monday = 0
  const out = new Array(7).fill(0);
  for (let i = 0; i < levels.length; i++) {
    if (levels.charCodeAt(i) > 48 && levels.charCodeAt(i) <= 57) out[(first + i) % 7]++;
  }
  return sum(out) > 0 ? out : null;
}

/** The dry two-word label and the one fact it rests on. null when there is no activity to read. */
function rhythmLabel(bands, weekendPct, hoursTotal) {
  const R = RHYTHM_RULES;
  const weekend = weekendPct != null && weekendPct >= R.weekend_pct;
  if (!hoursTotal) return weekend ? ['Weekend Warrior', `${weekendPct}% of activity on Sat and Sun`] : [null, null];
  const { morning, afternoon, evening, night } = bands;
  const all = [morning, afternoon, evening, night];
  const top = all.reduce((a, b) => (b.pct > a.pct ? b : a));
  const late = r1(evening.pct + night.pct);
  // a day spread over all four blocks is not a night habit, even though a quarter of it is after midnight
  if (all.every((b) => b.pct >= R.always_on_min_band_pct) && top.pct <= R.always_on_max_band_pct) {
    return ['Always On', `No block of the day under ${Math.floor(Math.min(...all.map((b) => b.pct)))}%`];
  }
  if (night.pct >= R.three_am_night_pct) return ['3 AM Regular', `${night.pct}% of prompts between midnight and 6 am`];
  if (weekend) return ['Weekend Warrior', `${weekendPct}% of activity on Sat and Sun`];
  if (late >= R.night_shift_late_pct && night.pct >= R.night_shift_night_pct) return ['Night Shift', `${late}% of prompts after 6 pm`];
  if (evening.pct >= R.evening_pct || top === evening) return ['Evening Builder', `${evening.pct}% of prompts between 6 pm and midnight`];
  return ['Daylight Grinder', `${r1(morning.pct + afternoon.pct)}% of prompts between 6 am and 6 pm`];
}

/**
 * The weekly rhythm from whatever is available.
 *
 * Weekdays come from, in order: `timestamps` (exact, local time of this machine), `weekdayCounts`
 * (exact, already bucketed), `heatmap` (active days per weekday: an approximation, flagged
 * estimated). With none of them the weekday fields are null: a weekday cannot be told from hours.
 * Hours come from `hourCounts` when given, else from `timestamps`.
 *
 * @param {object} input
 * @param {Array<number|string|Date>} [input.timestamps]  epoch ms (or seconds), ISO strings or Dates
 * @param {number[]|object} [input.hourCounts]     24 counts, local hour 0..23
 * @param {number} [input.year]                    keeps only timestamps of that local calendar year
 * @param {number[]|object} [input.weekdayCounts]  7 counts Monday first, or { Mon: n, ... }
 * @param {{levels: string, year?: number}} [input.heatmap]  the year heatmap of the payload
 */
export function computeRhythm({ timestamps, hourCounts, year, weekdayCounts, heatmap } = {}) {
  const y = Number.isInteger(Number(year)) && year != null ? Number(year) : null;

  let tsWeekdays = null;
  let tsHours = null;
  if (timestamps && typeof timestamps[Symbol.iterator] === 'function') {
    const wd = new Array(7).fill(0);
    const hr = new Array(24).fill(0);
    let n = 0;
    for (const t of timestamps) {
      const ms = toMs(t);
      if (ms === null) continue;
      const d = new Date(ms);
      if (y !== null && d.getFullYear() !== y) continue;
      wd[(d.getDay() + 6) % 7]++;
      hr[d.getHours()]++;
      n++;
    }
    if (n) {
      tsWeekdays = wd;
      tsHours = hr;
    }
  }

  const givenHours = normalizeHours(hourCounts);
  const hours = givenHours ?? tsHours ?? new Array(24).fill(0);
  const hoursBasis = givenHours ? 'hour_counts' : tsHours ? 'timestamps' : 'none';
  const hoursTotal = sum(hours);

  const givenWeekdays = normalizeWeekdays(weekdayCounts);
  const heatWeekdays = tsWeekdays || givenWeekdays ? null : weekdaysFromHeatmap(heatmap, y);
  const wdCounts = tsWeekdays ?? givenWeekdays ?? heatWeekdays ?? new Array(7).fill(0);
  const weekdaysBasis = tsWeekdays ? 'timestamps' : givenWeekdays ? 'weekday_counts' : heatWeekdays ? 'heatmap' : 'none';
  const total = sum(wdCounts);

  const weekdays = DAY_NAMES.map(([name, short], index) => ({
    name,
    short,
    index,
    count: wdCounts[index],
    pct: pct(wdCounts[index], total),
    is_weekend: index >= 5,
  }));
  const ranked = (cmp) => {
    if (!total) return null;
    const d = weekdays.reduce((a, b) => (cmp(b.count, a.count) ? b : a));
    return { name: d.name, short: d.short, index: d.index, count: d.count, share_pct: d.pct };
  };
  const weekendCount = wdCounts[5] + wdCounts[6];
  const weekendPct = total ? pct(weekendCount, total) : null;

  const time_bands = {};
  for (const b of TIME_BANDS) {
    let c = 0;
    for (let h = b.from; h <= b.to; h++) c += hours[h];
    time_bands[b.key] = { key: b.key, label: b.label, range: b.range, count: c, pct: pct(c, hoursTotal) };
  }
  let peak = null;
  let topBand = null;
  if (hoursTotal) {
    peak = 0;
    for (let h = 1; h < 24; h++) if (hours[h] > hours[peak]) peak = h;
    topBand = TIME_BANDS.reduce((a, b) => (time_bands[b.key].count > time_bands[a.key].count ? b : a)).key;
  }
  const [rhythm_label, rhythm_reason] = rhythmLabel(time_bands, weekendPct, hoursTotal);

  return {
    year: y,
    unit: weekdaysBasis === 'heatmap' ? 'active_days' : weekdaysBasis === 'none' ? null : 'prompts',
    total,
    weekdays,
    busiest_weekday: ranked((a, b) => a > b),
    quietest_weekday: ranked((a, b) => a < b),
    weekend_count: weekendCount,
    weekend_pct: weekendPct,
    hour_counts: hours,
    hours_total: hoursTotal,
    peak_hour: peak,
    time_bands,
    top_band: topBand,
    night_pct: time_bands.night.pct,
    rhythm_label,
    rhythm_reason,
    basis: { weekdays: weekdaysBasis, hours: hoursBasis },
    estimated: weekdaysBasis === 'heatmap',
    low_sample: hoursTotal < LOW_SAMPLE,
  };
}

/**
 * The rhythm of a payload: the full CLI payload, a chat-export payload, or the unpacked share view.
 * A share link carries the hourly histogram and the heatmap but no weekday split, so there the
 * weekdays are read off the heatmap and the result is flagged `estimated`.
 */
export function computeRhythmFromPayload(payload) {
  const p = payload ?? {};
  const rhythm = computeRhythm({
    timestamps: p.timestamps,
    hourCounts: p.prompts?.hourly_local ?? p.peak_chaos?.hourly_prompts_local ?? p.time?.hourly_prompts_local ?? p.hour_counts,
    weekdayCounts: p.prompts?.weekday_local ?? p.weekday_counts,
    heatmap: p.heatmap,
    year: p.meta?.year ?? p.year ?? p.heatmap?.year,
  });
  // an assistant's guess from chat memory carries one peak hour, not a histogram
  if (p.is_memory_estimate) rhythm.estimated = true;
  return rhythm;
}
