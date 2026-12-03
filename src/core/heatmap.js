// GENERATED from src/heatmap.mjs by scripts/sync-web.mjs. Do not edit: change the source and re-run.
// The year heatmap: one digit per calendar day. Pure (no Node APIs), shared with the browser viewer.
import { dayDiff } from './util.js';

/**
 * One digit per calendar day of the year: '0' = inactive, '1'..'4' = quartile of that day's activity
 * among the active days. Compact enough for the share link (a 365-character string).
 * @param {number} year
 * @param {Map<string, number>} valueByDay  'YYYY-MM-DD' -> tokens (or prompts)
 * @param {Set<string>} activeDays          days with any activity, even when the value is 0
 */
export function buildHeatmap(year, valueByDay, activeDays, { basis = 'tokens', peakDay = null, streak = null, lastDay = null } = {}) {
  const first = `${year}-01-01`;
  const days = dayDiff(first, `${year + 1}-01-01`);
  const index = (day) => (typeof day === 'string' && day.startsWith(`${year}-`) ? dayDiff(first, day) : null);
  const values = new Array(days).fill(0);
  const active = new Array(days).fill(false);
  for (const [day, v] of valueByDay) {
    const i = index(day);
    if (i !== null && v > 0) {
      values[i] = v;
      active[i] = true;
    }
  }
  for (const day of activeDays) {
    const i = index(day);
    if (i !== null) active[i] = true;
  }
  // quartile cut points over the days that have a value; with few days the busiest still reaches level 4
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  const cuts = [1, 2, 3].map((k) => sorted[Math.min(sorted.length - 1, Math.floor((k * sorted.length) / 4))] ?? Infinity);
  let levels = '';
  let activeCount = 0;
  for (let i = 0; i < days; i++) {
    if (!active[i]) {
      levels += '0';
      continue;
    }
    activeCount++;
    const v = values[i];
    levels += String(1 + (v >= cuts[0]) + (v >= cuts[1]) + (v >= cuts[2]));
  }
  return {
    year,
    days,
    basis,
    levels,
    active_days: activeCount,
    peak_day_index: index(peakDay),
    streak_start_index: streak?.days ? index(streak.start) : null,
    streak_end_index: streak?.days ? index(streak.end) : null,
    last_day_index: index(lastDay),
    level_thresholds: sorted.length ? cuts.map(Math.round) : null,
    note:
      "levels[i] is day i of the year (0 = Jan 1): '0' = inactive, '1'..'4' = quartile of that day's " +
      `${basis} among active days. An active day with no ${basis} recorded is level 1. Days after last_day_index have not happened yet.`,
  };
}
