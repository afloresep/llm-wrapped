// An invented year, in the compact share format the CLI puts behind #d=. Every number here is made
// up for the demo: it describes nobody. The parts that must agree with each other (model totals,
// provider shares, active days, the streak) are derived below so the twelve cards tell one story.

const YEAR = 2026;
const SERIES = ['Opus 5', 'Opus 4.7', 'GPT-6 Astra', 'Gemini 4 Neon', 'Opus 5.5', 'Sonnet 5'];
const DISPLAY = { 'Opus 5': 'Claude Opus 5', 'Opus 4.7': 'Claude Opus 4.7', 'GPT-6 Astra': 'GPT-6 Astra', 'Gemini 4 Neon': 'Gemini 4 Neon', 'Opus 5.5': 'Claude Opus 5.5', 'Sonnet 5': 'Claude Sonnet 5' };
const PROVIDER = { 'Opus 5': 'Claude', 'Opus 4.7': 'Claude', 'GPT-6 Astra': 'Codex', 'Gemini 4 Neon': 'Gemini', 'Opus 5.5': 'Claude', 'Sonnet 5': 'Claude' };
const USD_PER_M = { Claude: 0.83, Codex: 0.82, Gemini: 0.42 };

// per month: millions of tokens, then the share of each series in permille (the six models, then Other)
const MONTHS = [
  [120, 0, 880, 0, 0, 0, 60, 60],
  [210, 0, 900, 0, 0, 0, 50, 50],
  [340, 0, 860, 40, 0, 0, 50, 50],
  [460, 0, 820, 90, 0, 0, 40, 50],
  [520, 60, 720, 130, 0, 0, 40, 50],
  [610, 700, 90, 130, 20, 0, 20, 40],
  [690, 760, 20, 140, 30, 0, 10, 40],
  [560, 740, 0, 170, 50, 0, 10, 30],
  [720, 700, 0, 190, 70, 0, 10, 30],
  [640, 640, 0, 220, 90, 20, 0, 30],
  [780, 330, 0, 250, 250, 140, 0, 30],
  [564, 200, 0, 280, 270, 220, 0, 30],
];
const HOURLY = [42, 21, 9, 4, 2, 6, 18, 61, 148, 236, 281, 296, 214, 243, 288, 301, 279, 248, 211, 188, 172, 151, 112, 81];

const sum = (a) => a.reduce((x, y) => x + y, 0);
const r1 = (x) => Math.round(x * 10) / 10;
const dayIndex = (month, day) => Math.round((Date.UTC(YEAR, month - 1, day) - Date.UTC(YEAR, 0, 1)) / 864e5);
const iso = (index) => new Date(Date.UTC(YEAR, 0, 1 + index)).toISOString().slice(0, 10);

function heatmap() {
  const first = dayIndex(1, 6), last = dayIndex(12, 2), streak = [dayIndex(9, 1), dayIndex(9, 21)], peak = dayIndex(9, 17);
  const jan1 = (new Date(Date.UTC(YEAR, 0, 1)).getUTCDay() + 6) % 7; // Monday = 0
  let seed = 20260101;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  let levels = '';
  for (let i = 0; i <= last; i++) {
    const weekend = (jan1 + i) % 7 >= 5;
    const inStreak = i >= streak[0] && i <= streak[1];
    const roll = rnd(), size = rnd();
    const busy = 0.45 + 0.4 * (i / last); // the year gets busier
    const active = i >= first && (inStreak || roll < (weekend ? 0.3 : 0.74) * (0.55 + busy / 2));
    levels += !active ? '0' : i === peak ? '4' : String(1 + Math.min(3, Math.floor(size * busy * 4.4)));
  }
  let best = 0, run = 0, end = 0;
  for (let i = 0; i < levels.length; i++) {
    run = levels[i] === '0' ? 0 : run + 1;
    if (run > best) { best = run; end = i; }
  }
  return { levels, peak, last, streak: { days: best, start: end - best + 1, end }, active: levels.replace(/0/g, '').length };
}

function build() {
  const tokensM = sum(MONTHS.map((m) => m[0]));
  const bySeries = SERIES.map((_, j) => sum(MONTHS.map((m) => (m[0] * m[j + 1]) / 1000)));
  const other = tokensM - sum(bySeries);
  const models = SERIES.map((name, j) => ({ name, tokens: bySeries[j] })).sort((a, b) => b.tokens - a.tokens);
  const byProvider = { Claude: 0, Codex: other, Gemini: 0 };
  SERIES.forEach((name, j) => { byProvider[PROVIDER[name]] += bySeries[j]; });
  const providers = Object.entries(byProvider).sort((a, b) => b[1] - a[1]).map(([label, t]) => {
    const top = models.find((m) => PROVIDER[m.name] === label);
    return [label, r1((100 * t) / tokensM), Math.round(t * USD_PER_M[label]), Math.round(t), DISPLAY[top.name]];
  });
  const hm = heatmap();
  const prompts = sum(HOURLY);
  // prompts per weekday, Monday first: shares of the same total, Sunday takes the rounding remainder
  const weekdays = [0.172, 0.181, 0.176, 0.169, 0.148, 0.066].map((share) => Math.round(prompts * share));
  weekdays.push(prompts - sum(weekdays));
  const chapter = (a, b, title, lead) => {
    const slice = MONTHS.slice(a - 1, b);
    const total = sum(slice.map((m) => m[0]));
    const j = SERIES.indexOf(lead);
    return [a, b, title, r1((100 * sum(slice.map((m) => (m[0] * m[j + 1]) / 1000))) / total), r1((100 * total) / tokensM)];
  };
  const peakTokensM = 212;
  return {
    v: 1,
    y: YEAR,
    t: [tokensM, sum(providers.map((p) => p[2])), providers.length, 17, hm.active, hm.streak.days, prompts, 240, 29076, 93.4, 642, 0, hm.last + 1, 71],
    p: providers,
    m: models.map((m) => [DISPLAY[m.name], r1((100 * m.tokens) / tokensM), Math.round(m.tokens), PROVIDER[m.name]]),
    e: {
      n: SERIES,
      r: MONTHS,
      c: [chapter(1, 5, 'Opus 4.7 Era', 'Opus 4.7'), chapter(6, 10, 'Opus 5 Era', 'Opus 5'), chapter(11, 12, 'Multi-Engine Era', 'GPT-6 Astra')],
    },
    c: [-4.1, 5.6, -6.1, 6.4, 7.2, 'Hands-Off Boss', 'Compute Goblin', 'SOTA Chaser'],
    x: [112, 8.05, 6.64, 5.4, 9.6, 0.53, 0.75, 1210, 290, 2.31],
    val: [['Impatient Boss', '10:1 ratio'], ['Swarm Delegator', '240 subagents'], ['Deep Science Nerd', '81% science'], ['Model Hopper', '17 models'], ['Surgical', '112 chars median'], ['Occasional Offender', '0.75% swears']],
    k: {
      d: [iso(hm.peak), peakTokensM, r1((100 * peakTokensM) / tokensM), 'Claude Opus 5'],
      p: [`${YEAR}-03-11`, 96],
      s: [hm.streak.days, iso(hm.streak.start), iso(hm.streak.end)],
      l: [1184, 14.2, 6.8, `${YEAR}-07-22`],
      h: HOURLY,
      n: [r1((100 * (sum(HOURLY.slice(22)) + sum(HOURLY.slice(0, 6)))) / prompts), r1((100 * sum(HOURLY.slice(0, 5))) / prompts)],
    },
    o: [57, '240 subagents. 19 "please". Barely safe.'],
    ar: 'THE ORCHESTRATOR',
    rf: [[['continue', 212], ['yes', 97], ['fix it', 41], ['go on', 26], ['commit', 19]], 31.4, 2890, 48112, 8.1, 12, 57, 6, 23, 418, Math.round(prompts * 0.314)],
    sw: [38, 27, Math.round(prompts / 27), ['wtf', 'en', 14], [['en', 31, [['wtf', 14], ['damn', 6], ['crap', 5], ['shit', 3], ['stupid', 2], ['hell', 1]]], ['es', 7, [['joder', 4], ['mierda', 3]]]], ['wtf', 'en', 14]],
    hm: [hm.levels.replace(/0+$/, ''), hm.peak, hm.streak.start, hm.streak.end, 1, hm.last],
    xt: ['01-06', '12-02', 3, tokensM * 1e6 + 380112, 0, 71 * 1e6 + 204318],
    wd: weekdays,
    tk: [48, 461, [['thanks', 27], ['please', 19], ['gracias', 4]], [['why', 201], ['fix', 188], ['still', 143]], 61, prompts - 14, 19],
    hd: '@you',
  };
}

/** The demo share object: pass it to unpackShare(). */
export const DEMO_SHARE = build();
