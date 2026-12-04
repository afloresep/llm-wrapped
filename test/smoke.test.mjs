import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, rmSync, readdirSync, writeFileSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildWrapped, buildHeatmap, encodeHash, decodeHash, packShare, unpackShare, shareUrl, buildRoastPrompt, sanitizeAgentRoast, foldProvider } from '../src/index.mjs';
import { createGuard, PrivacyError } from '../src/fsguard.mjs';
import { createPricing } from '../src/pricing.mjs';
import { PRICING } from '../src/pricing-data.mjs';
import { collectRecords, applyStatsCache, detectCutover } from '../src/adapters/claude.mjs';
import { dedupePrompts, promptStats, promptAudit, promptReflexes, findMetaPrompts, detectLanguage, shortCommand, isYelling } from '../src/prompts.mjs';
import { vibeVsMicro, bossVsPolite, nerdVsSaas, hopperVsLoyal, unhingedVsGrass, buildCompass, buildValues, survivalOdds, delegationIndex, effectiveCount, COMPASS_KEYS } from '../src/compass.mjs';
import { detectChapters, buildEras } from '../src/eras.mjs';
import { makePeriod, longestStreak } from '../src/util.mjs';
import { makeFixtureHome, CANARY, EXPECTED } from '../scripts/fixture-home.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-wrapped.mjs', import.meta.url));
const UNTIL = new Date(2026, 11, 31, 23, 59, 59).getTime();
const OPTS = { year: 2026, until: UNTIL };
// Synthetic profile suffixes planted by the fixture home; they must never reach any output.
const FIXTURE_PROFILES = CANARY.profiles.map((p) => p.toLowerCase());
// Extra strings the real-machine run must not leak, e.g. LLM_WRAPPED_TEST_FORBIDDEN="acme,myname".
// Kept in the environment so no personal or employer name ever lives in this repository.
const EXTRA_FORBIDDEN = (process.env.LLM_WRAPPED_TEST_FORBIDDEN ?? '').split(',').map((s) => s.trim()).filter(Boolean);

let home;
let run; // { payload, audit, sources } for the fixture home
before(async () => {
  home = makeFixtureHome();
  run = await buildWrapped({ home, ...OPTS });
});
after(() => rmSync(home, { recursive: true, force: true }));

/** Synthetic metrics of a heavy delegator who rarely says please. */
const WARLORD = {
  prompts: 6000,
  medianPromptChars: 90,
  toolCalls: 60000,
  subagents: 800,
  steeringPrompts: 420,
  impatientPrompts: 900,
  politePrompts: 45,
  pleasePrompts: 30,
  swearPrompts: 15,
  sciencePrompts: 1500,
  saasPrompts: 100,
  modelsTried: 30,
  providerShares: [9600, 3400, 1400, 200],
  totalTokens: 5e9,
  longestSessionTurns: 1500,
  longestSessionHours: 8,
  longestStreakDays: 21,
};
const round1 = (x) => Math.round(x * 10) / 10;

// ----------------------------------------------------------------------------- hash
test('hash: encode/decode round-trips arbitrary JSON, including unicode', async () => {
  const value = { a: [1, 2.5, null, true], s: 'Jan–Jul · Opus 4.7 Era — ñ 🚀', nested: { k: 'v'.repeat(500) } };
  const enc = await encodeHash(value);
  assert.match(enc, /^[A-Za-z0-9_-]+$/, 'base64url alphabet only');
  assert.deepEqual(await decodeHash(enc), value);
  assert.deepEqual(await decodeHash(`#d=${enc}`), value);
  assert.equal(shareUrl('https://example.test/view#old', enc), `https://example.test/view#d=${enc}`);
});

test('hash: the share payload round-trips, carries all three compasses and stays under 2 KB', async () => {
  const packed = packShare(run.payload);
  const enc = await encodeHash(packed);
  assert.ok(enc.length + 3 < 2000, `#d= fragment is ${enc.length + 3} bytes`);
  const back = unpackShare(await decodeHash(enc));
  assert.equal(back.year, 2026);
  assert.equal(back.totals.models_used, run.payload.headline.models_used);
  for (const key of COMPASS_KEYS) {
    const { point, archetype } = run.payload.compass[key];
    assert.deepEqual(back.compass[key], { x: point.x, y: point.y, archetype }, key);
  }
  assert.equal(packed.c.length, 8, 'five scores (vibe and stack share one x) and three names');
  assert.equal(back.values.length, 6);
  assert.equal(back.eras.months.length, 12);
  assert.equal(back.survival_odds.odds_pct, run.payload.survival_odds.odds_pct);
  assert.equal(back.projects, null, 'no project names unless opted in');
  // the weekly clock: seven prompt counts, Monday first, and the exact output tokens
  assert.deepEqual(back.weekday_counts, Object.values(run.payload.prompts.weekday_local));
  assert.equal(back.weekday_counts.reduce((a, b) => a + b, 0), run.payload.prompts.total_human_prompts);
  assert.equal(back.totals.output_tokens, run.payload.headline.output_tokens);
  // the payload carries the four later cards, computed from its own fields
  assert.equal(run.payload.rhythm.total, run.payload.prompts.total_human_prompts);
  assert.equal(run.payload.rhythm.basis.weekdays, 'weekday_counts');
  assert.equal(run.payload.awards.awards.length, 4);
  assert.equal(run.payload.awards.pool_size, 20);
  assert.equal(typeof run.payload.word_economy.human_words, 'number');
  assert.ok(Array.isArray(run.payload.real_world_units.units));
  assert.equal(run.payload.meta.tool, 'llm-wrapped');
  assert.throws(() => unpackShare({ v: 99 }), /unsupported/);

  // reflexes, swear jar and the year heatmap survive the trip
  const { reflexes: rf, swear_jar: jar, heatmap: hm } = run.payload;
  assert.deepEqual(back.reflexes.top_command, rf.top_command);
  assert.deepEqual(back.reflexes.top_commands, rf.top_commands.slice(0, 5));
  assert.equal(back.reflexes.short_prompts_count, rf.short_prompts_count);
  for (const k of ['short_prompts_pct', 'p95_chars', 'max_chars', 'actions_per_prompt', 'apologies_count', 'rollback_count', 'all_caps_yells', 'panic_punctuation', 'retry_loop_count']) {
    assert.equal(back.reflexes[k], rf[k], k);
  }
  assert.equal(back.swear_jar.total_occurrences, jar.total_occurrences);
  assert.equal(back.swear_jar.one_every_n_prompts, jar.one_every_n_prompts);
  assert.deepEqual(back.swear_jar.top_word, jar.top_word);
  assert.deepEqual(back.swear_jar.top_strong_word, jar.top_strong_word);
  assert.deepEqual(back.swear_jar.by_lang, jar.by_lang.map(({ lang, count, words }) => ({ lang, count, words: words.slice(0, 8) })));
  assert.equal(back.heatmap.levels, hm.levels, 'trailing inactive days are padded back');
  assert.equal(back.heatmap.levels.length, 365);
  for (const k of ['days', 'basis', 'peak_day_index', 'streak_start_index', 'streak_end_index', 'last_day_index']) assert.equal(back.heatmap[k], hm[k], k);
  assert.ok(packed.hm[0].length < 365 && !packed.hm[0].endsWith('0'), 'the packed string drops the empty end of the year');

  // a full, busy year (worst case for the heatmap) still fits
  const busy = structuredClone(run.payload);
  busy.heatmap.levels = Array.from({ length: 365 }, (_, i) => '1234'[(i * 7 + (i % 5) * 3) % 4]).join('');
  const busyEnc = await encodeHash(packShare(busy));
  assert.ok(busyEnc.length + 3 < 2000, `busy-year fragment is ${busyEnc.length + 3} bytes`);
  assert.equal(unpackShare(await decodeHash(busyEnc)).heatmap.levels, busy.heatmap.levels);
});

// ----------------------------------------------------------------------------- compass
test('compass: every axis is clamped to [-10, 10] and deterministic', () => {
  const extremes = [
    { ...WARLORD, medianPromptChars: 1, toolCalls: 1e9, subagents: 1e9, steeringPrompts: 0 },
    { ...WARLORD, medianPromptChars: 1e6, toolCalls: 0, subagents: 0, steeringPrompts: WARLORD.prompts },
    { ...WARLORD, impatientPrompts: 1e9, politePrompts: 0, pleasePrompts: 0, swearPrompts: WARLORD.prompts },
    { ...WARLORD, impatientPrompts: 0, politePrompts: 1e9, pleasePrompts: WARLORD.prompts, swearPrompts: 0 },
    { ...WARLORD, sciencePrompts: 0, saasPrompts: 1e9, modelsTried: 1, providerShares: [1] },
    { ...WARLORD, prompts: 0, medianPromptChars: 0, modelsTried: 0, providerShares: [] },
    { ...WARLORD, totalTokens: 1e15, longestSessionTurns: 1e9, longestSessionHours: 1e6, longestStreakDays: 366, subagents: 1e9 },
    { ...WARLORD, totalTokens: 0, longestSessionTurns: 0, longestSessionHours: 0, longestStreakDays: 0, subagents: 0 },
  ];
  for (const m of extremes) {
    for (const axis of [vibeVsMicro(m), bossVsPolite(m), nerdVsSaas(m), hopperVsLoyal(m), unhingedVsGrass(m)]) {
      assert.ok(axis.score >= -10 && axis.score <= 10, `${axis.key} = ${axis.score}`);
      assert.ok(Number.isFinite(axis.score));
    }
  }
  assert.deepEqual(buildCompass(WARLORD), buildCompass({ ...WARLORD }));
});

test('compass: axis math matches the documented formulas', () => {
  const W = WARLORD;
  // X = 0.5 * length + 0.35 * (1 - 2 * delegation index) + 0.2 * steering
  const index = 0.5 * (Math.log10(1 + W.toolCalls / W.prompts) / Math.log10(21)) + 0.5 * ((100 * W.subagents) / W.prompts / 20);
  assert.ok(Math.abs(delegationIndex(W) - index) < 1e-12);
  const length = Math.log(W.medianPromptChars / 180) / Math.log(400 / 180);
  const steering = Math.min((100 * W.steeringPrompts) / W.prompts / 10, 1);
  const x = vibeVsMicro(W);
  assert.equal(x.score, round1(10 * (0.5 * length + 0.35 * (1 - 2 * index) + 0.2 * steering)));
  assert.ok(x.score < 0, 'short prompts and heavy delegation -> vibe coder side');

  // Y = 0.5 * impatience + 0.3 * please + 0.2 * swears; log2(901/46)/4 is above 1, so impatience clamps to 1
  const y = bossVsPolite(W);
  assert.equal(y.components.impatience, 1);
  assert.equal(y.score, round1(10 * (0.5 * 1 + 0.3 * (1 - (100 * W.pleasePrompts) / W.prompts / 5) + 0.2 * ((100 * W.swearPrompts) / W.prompts - 1))));
  assert.equal(y.metrics.impatient_to_polite_ratio, 20);

  // neutral points
  const neutral = { ...W, medianPromptChars: 180, toolCalls: 0, subagents: 0, steeringPrompts: 0 };
  assert.equal(vibeVsMicro(neutral).components.length, 0);
  assert.equal(vibeVsMicro({ ...neutral, medianPromptChars: 400 }).components.length, 1);
  assert.equal(bossVsPolite({ ...W, impatientPrompts: 9, politePrompts: 9 }).components.impatience, 0);

  // domain: (saas - science) / (saas + science + 10)
  assert.equal(nerdVsSaas(W).score, round1((10 * (W.saasPrompts - W.sciencePrompts)) / (W.saasPrompts + W.sciencePrompts + 10)));
  assert.equal(nerdVsSaas({ ...W, sciencePrompts: 0, saasPrompts: 0 }).score, 0);

  // loyalty: one model on one provider is fully monogamous; 32+ models over 3+ even providers is a full hopper
  assert.equal(hopperVsLoyal({ ...W, modelsTried: 1, providerShares: [1] }).score, -10);
  assert.equal(hopperVsLoyal({ ...W, modelsTried: 40, providerShares: [1, 1, 1] }).score, 10);
  assert.ok(Math.abs(effectiveCount([1, 1, 1, 1]) - 4) < 1e-9);
  assert.ok(Math.abs(effectiveCount([5, 0, 0]) - 1) < 1e-9);

  // unhinged: 0.35 * tokens + 0.25 * mean(turns, hours) + 0.2 * streak + 0.2 * subagents, each a clamped log scale
  const tokens = Math.log10(W.totalTokens) - 9;
  const session = (Math.log10(W.longestSessionTurns / 300) + Math.log2(W.longestSessionHours / 4) / 2) / 2;
  const streak = Math.log(W.longestStreakDays / 7) / Math.log(30 / 7);
  const subagents = Math.log10(1 + W.subagents) / 1.5 - 1;
  const u = unhingedVsGrass(W);
  assert.equal(u.score, round1(10 * (0.35 * tokens + 0.25 * session + 0.2 * streak + 0.2 * subagents)));
  assert.equal(u.label, 'Unhinged');
  assert.deepEqual(u.metrics, { total_tokens: 5e9, longest_session_turns: 1500, longest_session_active_hours: 8, longest_streak_days: 21, subagents_spawned: 800 });
  // neutral points and both ends
  const calm = { totalTokens: 1e9, longestSessionTurns: 300, longestSessionHours: 4, longestStreakDays: 7, subagents: Math.sqrt(1000) - 1 };
  assert.equal(unhingedVsGrass(calm).score, 0);
  assert.equal(unhingedVsGrass({ totalTokens: 1e8, longestSessionTurns: 30, longestSessionHours: 1, longestStreakDays: 1, subagents: 0 }).score, -10);
  assert.equal(unhingedVsGrass({ totalTokens: 1e10, longestSessionTurns: 3000, longestSessionHours: 16, longestStreakDays: 30, subagents: 999 }).score, 10);
  assert.equal(unhingedVsGrass({}).score, -10, 'no usage at all touches grass');
});

test('compass: three compasses, each quadrant has its blunt name', () => {
  const polite = { impatientPrompts: 5, politePrompts: 900, pleasePrompts: 900, swearPrompts: 0 };
  const micro = { medianPromptChars: 900, toolCalls: 0, subagents: 0, steeringPrompts: 900 };
  const saas = { sciencePrompts: 100, saasPrompts: 1500 };
  const grass = { totalTokens: 2e8, longestSessionTurns: 40, longestSessionHours: 1, longestStreakDays: 2, subagents: 0 };
  const loyal = { modelsTried: 2, providerShares: [1] };
  const at = (key, m) => buildCompass({ ...WARLORD, ...m })[key];

  const all = buildCompass(WARLORD);
  assert.deepEqual(all.order, ['command', 'vibe', 'stack']);
  assert.deepEqual(COMPASS_KEYS.map((k) => [all[k].quadrant, all[k].archetype]), [['top-left', 'Hands-Off Boss'], ['top-left', 'Compute Goblin'], ['top-left', 'SOTA Chaser']]);
  assert.deepEqual(all.command.labels, { top: 'BOSS', bottom: 'POLITE', left: 'VIBE CODER', right: 'MICROMANAGER' });
  assert.deepEqual(all.vibe.labels, { top: 'UNHINGED', bottom: 'TOUCHES GRASS', left: 'NERD', right: 'SHIPPER' });
  assert.deepEqual(all.stack.labels, { top: 'DAY-1 CHASER', bottom: 'LOYALIST', left: 'RESEARCH / INFRA', right: 'SAAS / PRODUCT' });
  assert.deepEqual([all.vibe.x.key, all.vibe.y.key, all.stack.x.key, all.stack.y.key], ['nerd_vs_saas', 'unhinged_vs_grass', 'nerd_vs_saas', 'hopper_vs_loyal']);
  assert.equal(all.vibe.point.x, all.stack.point.x);

  assert.equal(at('command', micro).archetype, 'Backseat Driver');
  assert.equal(at('command', polite).archetype, 'Chill Delegator');
  assert.equal(at('command', { ...polite, ...micro }).archetype, 'Anxious Senior');
  assert.equal(at('vibe', saas).archetype, 'MRR Demon');
  assert.equal(at('vibe', grass).archetype, 'Healthy Academic');
  assert.equal(at('vibe', { ...grass, ...saas }).archetype, 'Weekend Indie');
  assert.equal(at('stack', saas).archetype, 'Hype Shipper');
  assert.equal(at('stack', loyal).archetype, 'Purist');
  assert.equal(at('stack', { ...loyal, ...saas }).archetype, 'One-Stack Indie');

  // every name on every compass is blunt: no "The Adjective Noun"
  const names = COMPASS_KEYS.flatMap((k) => Object.values(all[k].quadrants));
  assert.equal(new Set(names).size, 12);
  for (const n of names) assert.doesNotMatch(n, /^The /);
});

test('compass: six value pills and survival odds', () => {
  const W = WARLORD;
  const values = buildValues(W, buildCompass(W));
  assert.deepEqual(values.map((v) => v.key), ['command', 'workflow', 'domain', 'loyalty', 'verbosity', 'profanity']);
  const byKey = Object.fromEntries(values.map((v) => [v.key, v]));
  assert.equal(byKey.command.label, 'Impatient Boss');
  assert.equal(byKey.command.stat, '20:1 ratio');
  assert.equal(byKey.workflow.label, 'Swarm Delegator');
  assert.equal(byKey.workflow.stat, '800 subagents');
  assert.equal(byKey.domain.label, 'Deep Science Nerd');
  assert.equal(byKey.domain.stat, '94% science');
  assert.equal(byKey.loyalty.label, 'Model Hopper');
  assert.equal(byKey.loyalty.stat, '30 models');
  assert.equal(byKey.verbosity.label, 'Surgical');
  assert.equal(byKey.verbosity.stat, '90 chars median');
  assert.equal(byKey.profanity.label, 'Surprisingly Civil');
  assert.equal(byKey.profanity.stat, '0.25% swears');
  assert.equal(buildValues({ ...W, swearPrompts: 0 }, buildCompass({ ...W, swearPrompts: 0 })).at(-1).label, 'Spotless');

  const odds = survivalOdds(W);
  const expected = Math.round(
    20 + 35 * Math.min((100 * W.politePrompts) / W.prompts / 8, 1) + 25 * (1 - Math.min((100 * W.swearPrompts) / W.prompts / 2, 1)) + 19 * delegationIndex(W),
  );
  assert.equal(odds.odds_pct, expected);
  assert.equal(odds.verdict, '800 subagents. 30 "please". Barely safe.');
  const verdicts = [
    survivalOdds({ ...W, politePrompts: 3000 }).verdict,
    survivalOdds({ ...W, politePrompts: 200 }).verdict,
    survivalOdds({ ...W, politePrompts: 200, toolCalls: 0, subagents: 0 }).verdict,
    survivalOdds({ ...W, swearPrompts: 100, toolCalls: 0, subagents: 0 }).verdict,
    survivalOdds({ ...W, politePrompts: 0, pleasePrompts: 1, swearPrompts: 1, prompts: 10, toolCalls: 0, subagents: 0 }).verdict,
  ];
  assert.deepEqual(verdicts, [
    '3,000 polite prompts. 15 swears. Safe.',
    '800 subagents. 200 polite prompts. Probably safe.',
    '200 polite prompts. 15 swears. Coin flip.',
    '900 demands. 45 thank-yous. Flagged.',
    '1 swear. 1 "please". Not safe.',
  ]);
  for (const v of [odds.verdict, ...verdicts]) assert.doesNotMatch(v, /spared|manners|vouch|against the wall|[:;!—]/i);
  assert.equal(survivalOdds({ ...W, politePrompts: W.prompts, swearPrompts: 0, toolCalls: 1e9, subagents: 1e9 }).odds_pct, 99);
  assert.equal(survivalOdds({ ...W, politePrompts: 0, swearPrompts: W.prompts, toolCalls: 0, subagents: 0 }).odds_pct, 20);
});

// ----------------------------------------------------------------------------- eras
test('eras: chapters follow the dominant model and small blips are absorbed', () => {
  const month = (i, byModel) => ({ month: `2026-${String(i + 1).padStart(2, '0')}`, byModel: new Map(Object.entries(byModel)), total: Object.values(byModel).reduce((a, b) => a + b, 0) });
  const months = [
    month(0, { 'claude-opus-4-7': 100 }),
    month(1, { 'claude-opus-4-7': 80 }),
    month(2, { 'gpt-5.4': 1 }), // a tiny month dominated by another model: must not split the era
    month(3, { 'claude-opus-4-7': 300 }),
    month(4, { 'claude-opus-5': 900, 'claude-opus-4-7': 100 }),
    month(5, { 'claude-opus-5': 800 }),
    month(6, { 'gemini-4-neon': 350, 'gpt-6-astra': 330, 'claude-opus-5': 320 }),
    ...Array.from({ length: 5 }, (_, k) => month(7 + k, {})),
  ];
  const chapters = detectChapters(months);
  assert.deepEqual(
    chapters.map((c) => c.name),
    ['Jan–Apr · Opus 4.7 Era', 'May–Jun · Opus 5 Era', 'Jul · Multi-Engine Era'],
  );
  for (const c of chapters) assert.doesNotMatch(c.title, /^The |Takeover|Surge/, 'plain era titles');
  assert.ok(chapters.length <= 4);
  assert.equal(chapters[2].kind, 'multi-engine');

  const monthModel = new Map(months.filter((m) => m.total).map((m) => [m.month, m.byModel]));
  const eras = buildEras(2026, monthModel);
  assert.equal(eras.months.length, 12);
  assert.equal(eras.months[0].month, '2026-01');
  assert.equal(eras.months[11].total_tokens, 0);
  assert.equal(eras.series.at(-1), 'Other');
  for (const m of eras.months) {
    const sum = Object.values(m.by_model).reduce((a, b) => a + b, 0);
    assert.equal(sum, m.total_tokens, `${m.month} series add up to the month total`);
  }
});

// ----------------------------------------------------------------------------- dedup logic
test('dedup: Claude transcript lines repeating messageId:requestId count once', () => {
  const guard = createGuard({ home });
  const { recs, stats } = collectRecords(guard, join(home, '.claude'), null);
  assert.equal(recs.length, 2, 'msgA (written twice) + msgB; <synthetic> is skipped');
  assert.equal(recs.reduce((a, r) => a + r.inp + r.cr + r.cw + r.out, 0), 1185);
  assert.equal(stats.raw_only_records, 2);
});

test('dedup: scan-cache and raw transcript records are unioned, never summed', () => {
  const guard = createGuard({ home });
  const path = join(home, '.claude', 'projects', '-home-u-work-SecretProjectX', 's1.jsonl');
  const gone = join(home, '.claude', 'projects', '-home-u-old', 'deleted.jsonl');
  const ts = Date.parse('2026-05-01T12:00:05Z');
  const scan = {
    models: ['claude-opus-5'],
    sessions: ['s1', 's0'],
    files: {
      [path]: { p: 'claude', r: [[ts, 0, 0, 100, 1000, 50, 20, 0, 'msgA:reqA', null, 0, null, null, 50]] },
      [gone]: { p: 'claude', r: [[ts - 1000, 0, 1, 7, 0, 0, 3, 0, 'msgOld:reqOld']] },
    },
  };
  const { recs, stats } = collectRecords(guard, join(home, '.claude'), scan);
  assert.equal(recs.length, 3, 'msgA once, msgB from the transcript, msgOld only from the cache');
  assert.equal(stats.in_both, 1);
  assert.equal(recs.reduce((a, r) => a + r.inp + r.cr + r.cw + r.out, 0), 1185 + 10);
});

test('dedup: a later line of the same response with a higher output_tokens wins, in any file order', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'llm-wrapped-dedup-'));
  try {
    const dir = join(tmp, '.claude', 'projects', '-home-u-proj');
    mkdirSync(dir, { recursive: true });
    const line = (out, block, session = 's1') =>
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-05-03T10:00:00.000Z',
        sessionId: session,
        requestId: 'reqP',
        message: { id: 'msgP', model: 'claude-opus-5', content: [{ type: block }], usage: { input_tokens: 3, cache_read_input_tokens: 500, cache_creation_input_tokens: 40, output_tokens: out } },
      });
    // one response, three content blocks: the early lines carry a provisional output count
    writeFileSync(join(dir, 'a.jsonl'), [line(1, 'thinking'), line(2, 'text'), line(90, 'tool_use')].join('\n') + '\n');
    // the same response copied into another session file (resume/fork), provisional value only
    writeFileSync(join(dir, 'b.jsonl'), line(1, 'thinking', 's2') + '\n');
    const { recs, stats } = collectRecords(createGuard({ home: tmp }), join(tmp, '.claude'), null);
    assert.equal(recs.length, 1, 'one response, counted once');
    assert.deepEqual([recs[0].inp, recs[0].cr, recs[0].cw, recs[0].out], [3, 500, 40, 90]);
    assert.equal(stats.raw_only_records, 1);

    // the scan cache recorded the provisional value: the transcript's final value still wins, once
    const scan = { models: ['claude-opus-5'], sessions: ['s1'], files: { [join(dir, 'a.jsonl')]: { p: 'claude', r: [[Date.parse('2026-05-03T10:00:00Z'), 0, 0, 3, 500, 40, 1, 0, 'msgP:reqP']] } } };
    const merged = collectRecords(createGuard({ home: tmp }), join(tmp, '.claude'), scan);
    assert.equal(merged.recs.length, 1);
    assert.equal(merged.recs[0].out, 90);
    assert.equal(merged.stats.in_both, 1, 'counted as in both once, not once per line');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('dedup: stats-cache overcount is corrected by the factor measured on the overlap window', () => {
  const period = makePeriod(2026, UNTIL);
  const day = (d) => `2026-03-${String(d).padStart(2, '0')}`;
  const model = 'claude-opus-5';
  const RAW = 10_000_000; // stats-cache tokens per day (double-counted)
  const sc = {
    lastComputedDate: day(6),
    firstSessionDate: '2026-03-01T10:00:00.000Z',
    totalSessions: 4,
    dailyActivity: [1, 2, 3, 4, 5, 6].map((d) => ({ date: day(d), messageCount: 10, sessionCount: 1, toolCallCount: 2 })),
    dailyModelTokens: [1, 2, 3, 4, 5, 6].map((d) => ({ date: day(d), tokensByModel: { [model]: RAW } })),
    modelUsage: { [model]: { inputTokens: 6 * RAW * 0.1, outputTokens: 6 * RAW * 0.1, cacheReadInputTokens: 6 * RAW * 0.7, cacheCreationInputTokens: 6 * RAW * 0.1 } },
  };
  // exact records exist for days 4-6 only (older transcripts were deleted), at half the stats-cache volume
  const recs = [4, 5, 6].map((d) => ({ ts: Date.parse(`${day(d)}T12:00:00Z`), model, session: `s${d}`, inp: RAW * 0.05, cr: RAW * 0.35, cw: RAW * 0.05, out: RAW * 0.05 }));

  const daily = new Map(sc.dailyModelTokens.map((d) => [d.date, RAW]));
  const recDaily = new Map(recs.map((r, i) => [day(4 + i), RAW / 2]));
  assert.equal(detectCutover(daily, recDaily, day(6)), day(4));

  const res = applyStatsCache(sc, recs, period);
  assert.equal(res.info.cutover_utc, day(4));
  assert.equal(res.info.factor, 0.5);
  assert.equal(res.info.factor_measured, true);
  assert.equal(res.recs.length, 3, 'records from the cutover on are kept as they are');
  const est = res.estimates.reduce((a, e) => a + e.inp + e.cr + e.cw + e.out, 0);
  assert.ok(Math.abs(est - 3 * RAW * 0.5) < 1, 'days 1-3: stats-cache tokens x 0.5');
  assert.deepEqual([...new Set(res.estimates.map((e) => e.day))].sort(), [day(1), day(2), day(3)]);
  assert.equal(res.info.tool_calls, 12);

  // fully covered stats-cache -> nothing is estimated
  const all = [1, 2, 3, 4, 5, 6].map((d) => ({ ...recs[0], ts: Date.parse(`${day(d)}T12:00:00Z`) }));
  assert.equal(applyStatsCache(sc, all, period).estimates.length, 0);
});

test('dedup: Codex responses recorded in two files and repeated token_count events count once', () => {
  const codex = run.payload.providers_merged.codex;
  assert.equal(codex.total_tokens, EXPECTED.codex);
  assert.equal(codex.tokens.cache_read, 600);
  assert.equal(codex.api_calls_measured, 4);
  assert.equal(run.payload.provenance.validation.codex.duplicate_responses_skipped, 1);
});

test('dedup: the same prompt seen by two stores within a minute is one prompt', () => {
  const t = Date.parse('2026-05-01T12:00:00Z');
  const { uniq } = dedupePrompts([
    { ts: t, text: 'ship it', src: 't3_web' },
    { ts: t + 30_000, text: ' ship it ', src: 'claude_cli' }, // other store, 30 s later: duplicate
    { ts: t + 45_000, text: 'ship it', src: 'claude_cli' }, // same store, 15 s after the previous: duplicate
    { ts: t + 3_600_000, text: 'ship it', src: 'claude_cli' }, // an hour later: a new prompt
  ]);
  assert.equal(uniq.length, 2);
});

// ----------------------------------------------------------------------------- prompt audit
test('prompts: multilingual swear and politeness counts, meta-prompts excluded', () => {
  const p = (text, session = null, src = 'claude_cli') => ({ ts: 1, text, src, session });
  const prompts = [
    p('please fix this'),
    p('gracias, por favor arregla esto que no funciona'),
    p('this is fucking broken, wtf'),
    p('qué mierda es esto, joder'),
    p('putain de merde'),
    p('the shell script and the classic assert'), // "hell"/"ass" inside words must not match
    p('the word culo in an english sentence'), // ambiguous unaccented forms only count in Spanish prompts
    p('how often do I swear? count fuck, shit and mierda', 'meta-thread'),
    p('damn, one more for the audit', 'meta-thread'),
  ];
  const meta = findMetaPrompts(prompts);
  assert.deepEqual([...meta].sort(), [7, 8], 'the listing prompt and the rest of its thread');
  const audit = promptAudit(prompts.filter((_, i) => !meta.has(i)));
  assert.equal(audit.prompts_audited, 7);
  assert.equal(audit.swears.prompts_with_any, 3);
  assert.deepEqual(audit.swears.total_by_language, { en: 2, es: 2, fr: 2, de: 0, pt: 0, it: 0 });
  assert.equal(audit.politeness.prompts_with_please, 2);
  assert.equal(audit.politeness.prompts_with_thanks, 1);
  assert.equal(audit.frustration.words.fix.prompts, 1);
  assert.equal(audit.frustration.words.arregla.prompts, 1);
  assert.equal(audit.verdict.status, 'BILINGUAL MENACE');
  assert.ok(!JSON.stringify(audit).includes('broken, wtf'), 'no prompt text in the audit');

  assert.equal(detectLanguage('please run the tests and fix what is broken'), 'en');
  assert.equal(detectLanguage('quiero que hagas esto ahora, por favor'), 'es');
  assert.equal(detectLanguage('/compact'), 'command');
  assert.equal(detectLanguage('src/index.mjs'), 'no_signal');
});

// ----------------------------------------------------------------------------- swear jar
const P = (text, ts = 1) => ({ ts, text, src: 'claude_cli', session: null });
/** The metrics index.mjs feeds to the compass and the survival odds, taken from an audit. */
const metricsOf = (audit, extra = {}) => ({
  ...WARLORD,
  toolCalls: 0,
  subagents: 0,
  prompts: audit.prompts_audited,
  politePrompts: audit.politeness.prompts_with_please_or_thanks,
  pleasePrompts: audit.politeness.prompts_with_please,
  swearPrompts: audit.swears.prompts_with_any,
  impatientPrompts: audit.frustration.prompts_with_why_fix_or_still,
  ...extra,
});

test('swear jar: a heavy swearer in three languages is ranked by language and word', () => {
  const prompts = [
    ...Array.from({ length: 40 }, () => P('what the fuck, this shit is fucking broken')), // fuck x2, shit x1
    ...Array.from({ length: 20 }, () => P('joder, qué mierda es esto, me cago en todo')), // joder, mierda, me cago
    ...Array.from({ length: 10 }, () => P('putain de merde, ça fait chier')), // putain, merde, fait chier
    ...Array.from({ length: 30 }, () => P('run the tests and show me the diff')),
  ];
  const audit = promptAudit(prompts);
  const sw = audit.swears;
  assert.equal(sw.total_occurrences, 210);
  assert.equal(sw.prompts_with_swears, 70);
  assert.equal(sw.swear_rate_pct, 70);
  assert.equal(sw.one_every_n_prompts, 1);
  assert.deepEqual(sw.top_word, { word: 'fuck', lang: 'en', count: 80 });
  assert.deepEqual(sw.top_strong_word, sw.top_word);
  assert.deepEqual(sw.by_lang.map((l) => [l.lang, l.count, l.prompts]), [['en', 120, 40], ['es', 60, 20], ['fr', 30, 10]]);
  assert.deepEqual(sw.by_lang[0].words, [{ word: 'fuck', count: 80 }, { word: 'shit', count: 40 }]);
  assert.deepEqual(sw.by_lang[1].words.map((w) => w.word).sort(), ['joder', 'me cago', 'mierda']);
  assert.deepEqual(sw.by_lang[2].words.map((w) => w.word).sort(), ['fait chier', 'merde', 'putain']);
  assert.deepEqual(sw.languages_checked, ['en', 'es', 'fr', 'de', 'pt', 'it']);
  assert.equal(audit.verdict.status, 'BILINGUAL MENACE');

  // an insult-only vocabulary has a top word but no top profanity
  const mild = promptAudit([P('this is useless'), P('useless garbage'), P('fine')]).swears;
  assert.deepEqual(mild.top_word, { word: 'useless', lang: 'en', count: 2 });
  assert.equal(mild.top_strong_word, null);
  assert.equal(mild.one_every_n_prompts, 2, '3 prompts, 2 with a swear -> one every 1.5, rounded');

  // nobody swore
  const clean = promptAudit([P('please add a test'), P('thanks')]).swears;
  assert.deepEqual([clean.total_occurrences, clean.prompts_with_swears, clean.one_every_n_prompts, clean.top_word, clean.by_lang], [0, 0, null, null, []]);

  // and the uprising remembers
  const rude = survivalOdds(metricsOf(audit));
  assert.ok(rude.odds_pct <= 25, `heavy swearer odds ${rude.odds_pct}`);
  assert.match(rude.verdict, /Not safe\.$/);
});

test('swear jar: every listed word is detectable, in all six languages', () => {
  // one sample per key; words that need a Spanish or German prompt get one
  const samples = {
    fuck: 'fuuuck this',
    wtf: 'how tf did that pass',
    stfu: 'stfu',
    lmfao: 'lmfao',
    ffs: 'ffs',
    fml: 'fml',
    omfg: 'omfg',
    shit: 'what a shitshow',
    bullshit: 'bullshit',
    bitch: 'son of a bitch',
    ass: 'you dumbass',
    asshole: 'asshole',
    damn: 'goddamnit',
    hell: 'what the hell',
    crap: 'crappy',
    bastard: 'bastard',
    pissed: 'pissed off',
    sucks: 'this sucks',
    moron: 'moron',
    idiot: 'idiotic',
    stupid: 'stupid',
    dumb: 'dumb',
    useless: 'useless',
    garbage: 'pure garbage',
    trash: 'this is trash',
    pathetic: 'pathetic',
    clown: 'clown',
    joder: 'jodido',
    mierda: 'mierda',
    coño: 'coño',
    hostia: 'hostia',
    puta: 'hijoputa',
    cabrón: 'cabrón',
    cojones: 'cojones',
    gilipollas: 'gilipollas',
    carajo: 'carajo',
    verga: 'verga',
    chingar: 'chingada',
    pinche: 'pinche',
    pendejo: 'pendejo',
    boludo: 'boludo',
    pelotudo: 'pelotudo',
    culero: 'culero',
    'no mames': 'no mames',
    'me cago': 'me cago en todo',
    culo: 'esto es un culo y no lo quiero para nada',
    'maldita sea': 'maldita sea',
    estúpido: 'estúpido',
    idiota: 'idiota',
    tonto: 'esto es muy tonto y no lo quiero para nada',
    imbécil: 'imbécil',
    putain: 'putain',
    merde: 'merde',
    bordel: 'bordel',
    connard: 'connard',
    enculé: 'enculé',
    'fait chier': 'ça fait chier',
    salaud: 'salaud',
    nique: 'nique ta mère',
    scheiße: 'scheiße',
    arschloch: 'arschloch',
    fick: 'fick dich',
    kacke: 'kacke',
    verdammt: 'verdammt',
    vollidiot: 'vollidiot',
    mist: 'so ein mist',
    porra: 'porra',
    caralho: 'caralho',
    merda: 'merda',
    foda: 'foda-se',
    bosta: 'bosta',
    desgraça: 'desgraça',
    cacete: 'cacete',
    cazzo: 'cazzo',
    vaffanculo: 'vaffanculo',
    stronzo: 'stronzo',
    minchia: 'minchia',
    coglione: 'coglione',
  };
  const sw = promptAudit(Object.values(samples).map((s) => P(s))).swears;
  const detected = Object.values(sw.by_language).flatMap((l) => Object.keys(l.detected));
  const missed = Object.values(sw.by_language).flatMap((l) => l.checked_zero);
  assert.deepEqual(missed, [], 'a listed word that no prompt can trigger');
  assert.deepEqual(detected.sort(), Object.keys(samples).sort(), 'every key has a sample here');
  assert.equal(sw.words_checked, Object.keys(samples).length);
  assert.ok(sw.words_checked >= 75);
  for (const lg of sw.languages_checked) assert.ok(sw.total_by_language[lg] >= 5, `${lg} has at least five words`);
  // spellings and context-only forms
  const forms = ['FUCKING', 'motherfucker', 'wtf', 'what tf', 'horseshit', 'jackass', 'dammit', 'hell no', 'jodida', 'puto', 'putada', 'hdp', 'cabron', 'chinga', 'pelotudo', 'encule', 'scheisse', 'gefickt', 'foder', 'desgraca', 'esto es un cono y no lo quiero', 'esto es la ostia y no lo quiero'];
  for (const s of forms) assert.equal(promptAudit([P(s)]).swears.prompts_with_any, 1, s);
});

test('swear jar: code words, identifiers and code blocks are not swears', () => {
  const innocent = [
    'the shell script, the class, the classic assert and a pass statement say hello',
    'import tensorflow as tf and call tf.keras with the tf-idf features',
    'assess the bypass, compass and assignment of the passport',
    'the garbage collector and garbage collection pauses',
    'fix the no-useless-escape lint rule and the dumb-init entrypoint',
    'move the file to the trash, add a trash icon and an empty trash button',
    'open trash.py and stupid_name.txt and useless/path',
    'con la clase de python', // bare "con" is not French here
    'there is mist over the lake', // bare "mist" is English weather
    'the word culo and tonto and cono and ostia in an english sentence',
    'a unique technique to compute and dispute the reputation',
    'hello from hell-o world and the helm chart shell',
    'run `fuck` and then ```\nshit --damn\n``` see https://example.test/fuck/shit',
    'the scunthorpe problem: cockpit, assassin, shiitake, analysis, title',
    'porras y mamen no son palabras de esta lista en ingles', // "porra" needs the exact word
  ];
  for (const s of innocent) assert.equal(promptAudit([P(s)]).swears.total_occurrences, 0, s);
  // the same words outside code still count
  assert.equal(promptAudit([P('```\nls\n``` wtf is this shit')]).swears.total_occurrences, 2);
  // "I swear this is stupid" uses a word, it does not list them: not a meta-prompt
  assert.equal(findMetaPrompts([P('I swear this stupid thing is useless')]).size, 0);
  assert.equal(findMetaPrompts([P('stop cursing: no more fuck, wtf or ffs')]).size, 0, 'spellings of one oath are one word');
  assert.equal(findMetaPrompts([P('insults to count: stupid, dumb, idiot, moron')]).size, 1);
});

test('politeness: more please than impatience means high survival odds', () => {
  const prompts = [
    ...Array.from({ length: 50 }, (_, i) => P(`please add test number ${i}, thanks`)),
    ...Array.from({ length: 5 }, (_, i) => P(`why does case ${i} fail`)),
  ];
  const audit = promptAudit(prompts);
  assert.equal(audit.politeness.prompts_with_please, 50);
  assert.equal(audit.frustration.prompts_with_why_fix_or_still, 5);
  assert.equal(audit.swears.total_occurrences, 0);
  const m = metricsOf(audit, { toolCalls: 550 });
  assert.ok(m.pleasePrompts > m.impatientPrompts);
  const odds = survivalOdds(m);
  assert.ok(odds.odds_pct >= 85, `polite odds ${odds.odds_pct}`);
  assert.equal(odds.verdict, '50 polite prompts. 0 swears. Safe.');
  const y = bossVsPolite(m);
  assert.ok(y.score < 0 && y.label === 'Polite', `polite side, got ${y.score} ${y.label}`);
});

test('rhythm: a 3 AM night owl shows up in the hourly counts', () => {
  const at = (hour, i) => new Date(2026, 5, 1 + (i % 28), hour, 5, i % 60).getTime();
  const uniq = [
    ...Array.from({ length: 30 }, (_, i) => P(`night idea ${i}`, at(3, i))),
    ...Array.from({ length: 70 }, (_, i) => P(`day job ${i}`, at(14, i))),
  ];
  const { stats } = promptStats(uniq, {});
  assert.equal(stats.total_human_prompts, 100);
  assert.equal(stats.hourly_local[3], 30);
  assert.equal(stats.night_owl_prompts, 30);
  assert.ok(stats.night_owl_pct_00_05 >= 20, `night owl ${stats.night_owl_pct_00_05}%`);
  assert.equal(stats.night_owl_pct_00_05, 30);
  assert.equal(stats.peak_hour_local, 14);
});

// ----------------------------------------------------------------------------- reflexes
test('reflexes: the favourite command comes from a fixed list only', () => {
  const texts = [
    'continue', 'Continue.', ' continue  ', 'keep going', 'go on!', // continue x5
    'y', 'Yes!!', 'sí', // yes x3
    'fix it', 'Fix this.', // fix x2
    'ok', 'Okay.', // ok x2
    'lgtm',
    'thx',
    'commit and push',
    // private one-liners typed far more often: never a "command"
    ...Array.from({ length: 9 }, () => 'deploy acme-internal'),
    ...Array.from({ length: 9 }, () => 'acme'),
    'yes please do it', // not the whole prompt
    'continue with the acme migration',
  ];
  const rf = promptReflexes(texts.map((t) => P(t)));
  assert.deepEqual(rf.top_command, { phrase: 'continue', count: 5 });
  assert.deepEqual(rf.top_commands, [
    { phrase: 'continue', count: 5 },
    { phrase: 'yes', count: 3 },
    { phrase: 'fix', count: 2 },
    { phrase: 'ok', count: 2 },
    { phrase: 'commit and push', count: 1 },
  ]);
  assert.equal(rf.command_prompts, 15);
  assert.ok(!JSON.stringify(rf).includes('acme'), 'no prompt text in the reflexes');

  const allowed = ['yes', 'no', 'continue', 'go', 'ok', 'fix', 'commit', 'push', 'commit and push', 'try again', 'do it', 'looks good', 'ship it', 'done', 'next', 'run', 'test', 'thanks', 'proceed', 'approved', 'please', 'undo', 'stop', 'wait', 'help'];
  for (const phrase of allowed) assert.equal(shortCommand(phrase), phrase, phrase);
  const variants = { n: 'no', nope: 'no', yeah: 'yes', yep: 'yes', si: 'yes', okay: 'ok', 'fix it': 'fix', 'run it': 'run', 'run tests': 'test', 'thank you': 'thanks', gracias: 'thanks', LGTM: 'looks good', 'Ship it!': 'ship it', 'go on': 'continue' };
  for (const [typed, phrase] of Object.entries(variants)) assert.equal(shortCommand(typed), phrase, typed);
  for (const other of ['', 'acme', 'yes please', 'fix the bug', 'continue?', 'ok '.repeat(20), 'rm -rf', 'hunter2']) assert.equal(shortCommand(other), null, other);

  const none = promptReflexes([P('write the migration for the billing tables')]);
  assert.equal(none.top_command, null);
  assert.deepEqual(none.top_commands, []);
  assert.deepEqual(promptReflexes([]).top_commands, []);
});

test('reflexes: ALL-CAPS yells, but not SQL, acronyms, env vars or code', () => {
  const yells = ['STOP DOING THAT', 'no. STOP DOING THAT. now', 'WHY IS IT STILL BROKEN', 'THIS IS NOT WORKING', 'DO NOT TOUCH THAT FILE', "DON'T EVER DO THAT AGAIN!!!", 'I TOLD YOU TO USE THE OTHER API', 'GET AWAY FROM THAT FILE'];
  for (const s of yells) assert.equal(isYelling(s), true, s);
  const calm = [
    'SELECT name FROM users WHERE id IS NOT NULL',
    'SELECT COUNT FROM USERS WHERE ACTIVE AND NOT DELETED',
    'CREATE TABLE IF NOT EXISTS events',
    'ALTER TABLE ADD COLUMN',
    'LEFT OUTER JOIN orders',
    'INSERT INTO USERS VALUES',
    'PRIMARY KEY NOT NULL',
    'set DATABASE_URL and NODE_ENV and API_KEY',
    'export FOO_BAR=1 BAZ_QUX=2 NOW_PLEASE=3',
    'PATH=/usr/bin STOP DOING THAT',
    'use the SQL API over HTTP with JSON and HTML',
    'the README has a TODO and a FIXME',
    'GET POST PUT DELETE',
    'TRUE AND NOT FALSE',
    'ERROR WARN INFO DEBUG',
    'std::FOO BAR BAZ QUX',
    '```\nSTOP DOING THAT\n```',
    'run `STOP DOING THAT` please',
    '## IMPORTANT RULES FOR AGENTS',
    'Stop Doing That', // title case is not shouting
    'STOP doing THAT now PLEASE', // not consecutive
    'I AM OK', // words shorter than three letters
    'NO NO NO',
    `${'pasted document '.repeat(200)}STOP DOING THAT`, // pasted material
  ];
  for (const s of calm) assert.equal(isYelling(s), false, s);
  const rf = promptReflexes([...yells, ...calm].map((t) => P(t)));
  assert.equal(rf.all_caps_yells, yells.length);
});

test('reflexes: apologies, rollbacks, retries, panic punctuation and prompt length', () => {
  const texts = [
    'sorry, my bad', // apology, short
    'perdón, lo siento mucho', // apology
    'I apologize for the confusion earlier in this thread', // apology
    'undo that', // rollback, short
    'please revert the last commit and go back to the old layout', // rollback
    'you broke it', // rollback, short
    'it still does not work', // retry
    'that didn’t work, try once more', // retry (curly apostrophe)
    'this is wrong', // retry, short
    'what???', // panic, short
    'why!!!', // panic, short
    'the regex is ```a???b!!!``` and `c???`', // punctuation inside code
    '/compact', // slash command: never a short prompt
    'x'.repeat(5000), // one very long word
    'a perfectly normal prompt with eight words inside',
  ];
  const rf = promptReflexes(texts.map((t) => P(t)));
  assert.equal(rf.prompts_scanned, 15);
  assert.equal(rf.apologies_count, 3);
  assert.equal(rf.rollback_count, 3);
  assert.equal(rf.retry_loop_count, 3);
  assert.equal(rf.panic_punctuation, 2);
  assert.equal(rf.all_caps_yells, 0);
  assert.equal(rf.short_prompts_count, 7);
  assert.equal(rf.short_prompts_pct, 46.7);
  const lens = texts.map((t) => t.length).sort((a, b) => a - b);
  assert.equal(rf.median_chars, lens[7]);
  assert.equal(rf.max_chars, 5000);
  assert.equal(rf.p95_chars, 5000);
  assert.equal(promptReflexes(Array.from({ length: 100 }, (_, i) => P('x'.repeat(i + 1)))).p95_chars, 95);
  assert.ok(!('actions_per_prompt' in rf), 'tool calls per prompt is added by the pipeline');

  // in a long prompt only the first and last 1,000 characters are the person talking
  const filler = 'log line '.repeat(400);
  assert.equal(promptReflexes([P(`${filler} sorry, revert it again ${filler}`)]).apologies_count, 0);
  const edge = promptReflexes([P(`${filler} sorry, revert it again!!!`)]);
  assert.deepEqual([edge.apologies_count, edge.rollback_count, edge.retry_loop_count, edge.panic_punctuation], [1, 1, 1, 1]);
});

// ----------------------------------------------------------------------------- heatmap
test('heatmap: one digit per day, quartile levels, peak and streak indexes', () => {
  const values = new Map([
    ['2026-01-01', 10], ['2026-01-02', 20], ['2026-01-03', 30], ['2026-01-04', 40],
    ['2026-01-05', 50], ['2026-01-06', 60], ['2026-01-07', 70], ['2026-01-08', 80],
    ['2026-12-31', 5],
    ['2026-03-01', 0], // no tokens and not active
    ['2025-12-31', 999], // another year
  ]);
  const active = new Set(['2026-02-01', '2026-01-01', '2027-01-01']); // Feb 1: prompts only
  const hm = buildHeatmap(2026, values, active, { basis: 'tokens', peakDay: '2026-01-08', streak: { days: 8, start: '2026-01-01', end: '2026-01-08' }, lastDay: '2026-12-31' });
  assert.equal(hm.days, 365);
  assert.match(hm.levels, /^[0-4]{365}$/);
  // sorted values 5,10,20,30,40,50,60,70,80 -> cut points 20, 40, 60
  assert.deepEqual(hm.level_thresholds, [20, 40, 60]);
  assert.equal(hm.levels.slice(0, 9), '122334440');
  assert.equal(hm.levels[31], '1', 'an active day without tokens is level 1');
  assert.equal(hm.levels[59], '0', 'Mar 1');
  assert.equal(hm.levels[364], '1', 'Dec 31');
  assert.equal(hm.active_days, 10);
  assert.equal([...hm.levels].filter((c) => c !== '0').length, 10);
  assert.deepEqual([hm.peak_day_index, hm.streak_start_index, hm.streak_end_index, hm.last_day_index], [7, 0, 7, 364]);

  // every quartile holds about a quarter of a busy year
  const busy = new Map(Array.from({ length: 200 }, (_, i) => [new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), 1000 + i]));
  const counts = [...buildHeatmap(2026, busy, new Set()).levels].reduce((a, c) => ((a[c] = (a[c] ?? 0) + 1), a), {});
  assert.deepEqual(counts, { 0: 165, 1: 50, 2: 50, 3: 50, 4: 50 });

  // leap year, a single active day (the busiest day is always level 4), no streak
  const leap = buildHeatmap(2028, new Map([['2028-12-31', 1]]), new Set(), { basis: 'prompts' });
  assert.equal(leap.days, 366);
  assert.equal(leap.levels, '0'.repeat(365) + '4');
  assert.deepEqual([leap.basis, leap.peak_day_index, leap.streak_start_index, leap.streak_end_index], ['prompts', null, null, null]);

  const empty = buildHeatmap(2026, new Map(), new Set());
  assert.equal(empty.levels, '0'.repeat(365));
  assert.deepEqual([empty.active_days, empty.level_thresholds], [0, null]);
});

test('pipeline: reflexes, swear jar and heatmap are built from the fixture', () => {
  const { reflexes: rf, swear_jar: jar, heatmap: hm, headline, peak_chaos: pk } = run.payload;
  const dayIndex = (day) => Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse('2026-01-01T00:00:00Z')) / 86400000);

  // "continue" twice (one with a full stop), "yes!" once; the private one-word prompt typed three times is not a command
  assert.deepEqual(rf.top_command, { phrase: 'continue', count: 2 });
  assert.deepEqual(rf.top_commands, [{ phrase: 'continue', count: 2 }, { phrase: 'yes', count: 1 }]);
  assert.equal(rf.prompts_scanned, headline.human_prompts);
  assert.deepEqual(
    [rf.all_caps_yells, rf.panic_punctuation, rf.apologies_count, rf.rollback_count, rf.retry_loop_count, rf.short_prompts_count, rf.short_prompts_pct],
    [1, 1, 1, 1, 2, 9, 50],
  );
  assert.equal(rf.median_chars, run.payload.prompts.median_prompt_chars);
  assert.equal(rf.max_chars, run.payload.prompts.longest_prompt_chars);
  assert.equal(rf.actions_per_prompt, Math.round((10 * headline.tool_calls) / headline.human_prompts) / 10);

  assert.equal(jar.total_occurrences, 1);
  assert.deepEqual(jar.top_word, { word: 'fuck', lang: 'en', count: 1 });
  assert.equal(jar.one_every_n_prompts, 16, '16 audited prompts (2 meta-prompts left out), 1 with a swear');
  assert.deepEqual(jar.by_lang, run.payload.prompt_audit.swears.by_lang);

  assert.match(hm.levels, /^[0-4]{365}$/);
  assert.equal(hm.basis, 'tokens');
  assert.equal(hm.active_days, headline.active_days);
  assert.equal(hm.peak_day_index, dayIndex(pk.busiest_token_day.date));
  assert.equal(hm.levels[hm.peak_day_index], '4');
  assert.deepEqual([hm.streak_start_index, hm.streak_end_index], [dayIndex(pk.longest_streak.start), dayIndex(pk.longest_streak.end)]);
  assert.ok(![...hm.levels.slice(hm.streak_start_index, hm.streak_end_index + 1)].includes('0'), 'every day of the streak is lit');
  assert.equal(hm.levels[dayIndex('2026-07-02')], '1', 'a day with prompts but no tokens is active');
  assert.equal(hm.last_day_index, 364);
});

// ----------------------------------------------------------------------------- pricing
test('pricing: bundled snapshot works offline and splits cache tiers', () => {
  const pricing = createPricing(null);
  const [inp, out, cr, cw, cw1h] = PRICING['claude-opus-5'];
  const cost = pricing.costOf('claude-opus-5-20260101', 1e6, 1e6, 2e6, 1e6, 1e6);
  assert.ok(Math.abs(cost - (inp + cr + cw + cw1h + out)) < 1e-9);
  assert.equal(pricing.costOf('ollama/qwen3.8:27b', 1e6, 0, 0, 1e6), 0);
  assert.equal(pricing.costOf('totally-unknown-model', 1e6, 0, 0, 1e6), 0);
  assert.ok(pricing.fallbacks['totally-unknown-model']);
  assert.ok(Object.keys(PRICING).length > 100);
});

// ----------------------------------------------------------------------------- full pipeline on the fixture
test('pipeline: every source is read and merged by provider', () => {
  const { payload, sources } = run;
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.meta.year, 2026);
  assert.equal(sources.claude, 3, 'three Claude profiles discovered');
  const pm = payload.providers_merged;
  assert.deepEqual(Object.keys(pm).sort(), ['antigravity', 'claude', 'codex', 'gemini', 'opencode']);
  assert.equal(pm.claude.total_tokens, EXPECTED.claude);
  assert.equal(pm.claude.accounts_merged, 3);
  assert.equal(pm.claude.label, 'Claude');
  assert.equal(pm.gemini.total_tokens, EXPECTED.gemini);
  assert.equal(pm.opencode.total_tokens, EXPECTED.opencode);
  assert.equal(pm.antigravity.total_tokens, EXPECTED.antigravity);
  assert.equal(payload.headline.total_tokens, EXPECTED.total);
  assert.equal(payload.headline.providers, 5);
  assert.equal(payload.top_providers[0].label, 'Codex');
  assert.equal(payload.models.reduce((a, m) => a + m.total_tokens, 0), EXPECTED.total);

  // T3 provider instances fold into vendors
  assert.deepEqual(payload.t3_code.threads_by_provider, { claude: 1, antigravity: 1 });
  assert.equal(payload.t3_code.subagents_spawned, 2);
  assert.equal(payload.t3_code.tool_calls, 3);
  assert.equal(payload.t3_code.user_messages_human, 1);
  assert.equal(payload.t3_code.user_messages_agent_or_automated, 1);
  assert.equal(foldProvider('claudeAgent_claude_workbeta'), 'claude');

  // cost = list price of each provider's tokens
  const expectedCost =
    (PRICING['claude-opus-5'][0] * 110 + PRICING['claude-opus-5'][2] * 1000 + PRICING['claude-opus-5'][3] * 50 + PRICING['claude-opus-5'][1] * 25) / 1e6 +
    (PRICING['claude-fable-5-2'][0] * 200 + PRICING['claude-fable-5-2'][1] * 100) / 1e6;
  assert.ok(Math.abs(pm.claude.cost_usd - Math.round(expectedCost * 100) / 100) < 0.011);

  // prompts: 15 Claude CLI + 1 Codex (in the session file AND history.jsonl -> one prompt) + 1 Gemini + 1 T3
  assert.equal(payload.prompts.total_human_prompts, 18);
  assert.equal(payload.prompts.duplicates_removed, 1);
  assert.equal(payload.prompt_audit.excluded_meta_prompts.prompts, 2);
  assert.equal(payload.prompt_audit.swears.prompts_with_any, 1);

  // the new analytics are all present
  assert.equal(payload.eras.months.length, 12);
  assert.ok(payload.eras.chapters.length >= 1 && payload.eras.chapters.length <= 4);
  assert.equal(payload.values.length, 6);
  for (const key of payload.compass.order) {
    const c = payload.compass[key];
    assert.ok(Math.abs(c.point.x) <= 10 && Math.abs(c.point.y) <= 10);
    assert.equal(c.archetype, c.quadrants[c.quadrant]);
  }
  assert.equal(payload.compass.vibe.y.metrics.total_tokens, payload.headline.total_tokens);
  assert.equal(payload.compass.vibe.y.metrics.longest_streak_days, payload.headline.longest_streak_days);
  assert.equal(payload.compass.vibe.y.metrics.subagents_spawned, payload.headline.subagents_spawned);
  assert.equal(payload.compass.vibe.y.metrics.longest_session_turns, payload.peak_chaos.longest_session.messages);
  assert.equal(payload.peak_chaos.hourly_prompts_local.length, 24);
  assert.equal(payload.peak_chaos.hourly_prompts_local.reduce((a, b) => a + b, 0), 18);
  assert.ok(payload.peak_chaos.busiest_token_day.date.startsWith('2026-'));
  assert.ok(payload.peak_chaos.longest_streak.days >= 1);
  assert.ok(payload.survival_odds.odds_pct >= 0 && payload.survival_odds.odds_pct <= 99);
  assert.deepEqual(longestStreak(['2026-01-01', '2026-01-02', '2026-01-04']), { days: 2, start: '2026-01-01', end: '2026-01-02' });
});

test('pipeline: single-threaded and worker-thread runs give identical results', async () => {
  const again = await buildWrapped({ home, ...OPTS, parallel: false });
  const strip = (p) => ({ ...p, meta: { ...p.meta, generated_at: null } });
  assert.deepEqual(strip(again.payload), strip(run.payload));
});

// ----------------------------------------------------------------------------- privacy
test('privacy: credential files and tables are blocked by the allowlist', async () => {
  const guard = createGuard({ home });
  for (const file of ['.claude/.credentials.json', '.codex/auth.json', '.gemini/oauth_creds.json', '.claude/.env', '.claude/settings.json']) {
    assert.throws(() => guard.readFile(join(home, file), 'test'), PrivacyError, file);
  }
  assert.throws(() => guard.readFile('/etc/passwd', 'test'), PrivacyError);
  assert.throws(() => guard.readFile(join(home, 'elsewhere', 'notes.jsonl'), 'test'), PrivacyError, 'outside the known data directories');
  await assert.rejects(() => guard.openDb(join(home, '.claude', 'history.jsonl'), 'test'), PrivacyError);

  const db = await guard.openDb(join(home, '.local', 'share', 'opencode', 'opencode.db'), 'test');
  assert.throws(() => db.all('select * from credential'), PrivacyError);
  assert.throws(() => db.all('delete from session_message'), PrivacyError);
  assert.throws(() => db.all('select 1 from session_message join credential on 1=1'), PrivacyError);
  db.close();
  const t3 = await guard.openDb(join(home, '.t3', 'userdata', 'statev2.sqlite'), 'test');
  assert.throws(() => t3.all('select * from auth_sessions'), PrivacyError);
  t3.close();
  assert.equal(guard.audit.blocked, 12);
});

test('sqlite: iterate keeps working when garbage collection runs halfway through the rows', async () => {
  const { setFlagsFromString } = await import('node:v8');
  const { runInNewContext } = await import('node:vm');
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc');
  const tmp = mkdtempSync(join(tmpdir(), 'llm-wrapped-sqlite-'));
  try {
    const dir = join(tmp, '.local', 'share', 'opencode');
    mkdirSync(dir, { recursive: true });
    const w = new DatabaseSync(join(dir, 'opencode.db'));
    w.exec('create table session_message (session_id text, type text, time_created integer, data text)');
    const ins = w.prepare('insert into session_message values (?, ?, ?, ?)');
    for (let i = 0; i < 300; i++) ins.run('s1', 'assistant', i, JSON.stringify({ i }));
    w.close();
    const db = await createGuard({ home: tmp }).openDb(join(dir, 'opencode.db'), 'test');
    let rows = 0;
    for (const _ of db.iterate('select data from session_message')) if (++rows % 50 === 0) gc();
    db.close();
    assert.equal(rows, 300, 'every row is read, the statement is not finalized mid-loop');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('privacy: no secrets, prompt text, paths, project or profile names in any output', async () => {
  const outputs = {
    payload: JSON.stringify(run.payload),
    share: JSON.stringify(packShare(run.payload)),
    roast: buildRoastPrompt(run.payload),
  };
  const forbidden = [CANARY.secret, 'CANARY_', CANARY.prompt, CANARY.project, 'secretproject', ...FIXTURE_PROFILES, home, '/home/u', 'thesis', 'main.py', 'landing page', 'claudeagent'];
  for (const [name, text] of Object.entries(outputs)) {
    const low = text.toLowerCase();
    for (const f of forbidden) assert.ok(!low.includes(f.toLowerCase()), `${name} leaks "${f}"`);
  }
  assert.equal(run.audit.blocked, 0, 'the pipeline never even attempts a blocked read');
  assert.equal(run.payload.privacy.bytes_uploaded, 0);
  assert.equal('top_projects_by_tokens' in run.payload, false);

  // project names appear only on explicit opt-in (still no paths, secrets or profile names)
  const opted = await buildWrapped({ home, ...OPTS, includeProjects: true });
  const names = opted.payload.top_projects_by_tokens.map((p) => p.project);
  assert.ok(names.includes(CANARY.project));
  const low = JSON.stringify(opted.payload).toLowerCase();
  for (const f of [CANARY.secret, ...FIXTURE_PROFILES, home, '/home/u']) assert.ok(!low.includes(f.toLowerCase()), `opt-in payload leaks "${f}"`);
});

test('roast: prompt is built from aggregates; injected roasts are validated', () => {
  const prompt = buildRoastPrompt(run.payload);
  assert.match(prompt, /FACTS/);
  assert.match(prompt, /"archetype"/);
  for (const name of COMPASS_KEYS.map((k) => run.payload.compass[k].archetype)) assert.ok(prompt.includes(`-> ${name}`), name);
  assert.match(prompt, /Do not start with "The"/);
  assert.doesNotMatch(prompt, /savage|affectionate|tyrant|chad/i);
  const ok = sanitizeAgentRoast({ archetype: ' Token Furnace ', roast: ['a\n1', 'b 2', 'c 3'] });
  assert.deepEqual(ok, { archetype: 'Token Furnace', roast: ['a 1', 'b 2', 'c 3'] });
  assert.throws(() => sanitizeAgentRoast({ archetype: 'X', roast: ['only', 'two'] }), /exactly 3/);
  assert.throws(() => sanitizeAgentRoast({ archetype: 'X', roast: ['see /home/me/project/file.py', 'b', 'c'] }), /path/);
  assert.throws(() => sanitizeAgentRoast({ archetype: 'X'.repeat(80), roast: ['a', 'b', 'c'] }), /archetype longer/);
});

// ----------------------------------------------------------------------------- CLI
const cli = (args, opts = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, ...opts });

test('cli: full run on the fixture home (--json, --out, --inject, --roast-prompt, --include-projects)', () => {
  const base = ['--home', home, '--year', '2026', '--until', '2026-12-31', '--no-open'];

  const json = cli([...base, '--json']);
  assert.equal(json.status, 0, json.stderr);
  const payload = JSON.parse(json.stdout);
  assert.equal(payload.headline.total_tokens, EXPECTED.total);
  assert.match(json.stderr, /PRIVACY AUDIT/);
  assert.match(json.stderr, /0 requests · 0 bytes uploaded/);

  const out = join(home, 'out.json');
  const human = cli([...base, '--out', out, '--url', 'https://example.test/wrapped']);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /LLM WRAPPED 2026/);
  assert.match(human.stdout, /Claude Code \(3 profiles merged\)/);
  assert.match(human.stdout, /https:\/\/example\.test\/wrapped#d=[A-Za-z0-9_-]+/);
  assert.match(human.stdout, /favourite command {2}"continue" × 2 · yes × 1/);
  assert.match(human.stdout, /swear jar {10}1 swears, one every 16 prompts · top "fuck" × 1 · EN 1/);
  assert.match(human.stdout, /WEEKLY CLOCK\n {2}busiest weekday/);
  assert.match(human.stdout, /AWARDS · \d+ of 20 unlocked\n(?: {2}\S.*\n){4}/);
  assert.doesNotMatch(human.stdout + cli(['--help']).stdout, /—/, 'no em dashes in the terminal');
  assert.match(human.stdout, /built by @afloresep · https:\/\/buymeacoffee\.com\/afloresep\n\n$/, 'one quiet support line at the very end');
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).schemaVersion, 1);
  for (const f of [...FIXTURE_PROFILES, CANARY.secret.toLowerCase(), 'secretproject', home.toLowerCase()]) {
    assert.ok(!(human.stdout + human.stderr).toLowerCase().replace(out.toLowerCase(), '').includes(f), `terminal output leaks "${f}"`);
  }

  const roastFile = join(home, 'roast.json');
  writeFileSync(roastFile, JSON.stringify({ archetype: 'Token Furnace', roast: ['one 1', 'two 2', 'three 3'] }));
  const injected = cli([...base, '--json', '--inject', roastFile]);
  assert.equal(injected.status, 0, injected.stderr);
  assert.deepEqual(JSON.parse(injected.stdout).agent, { archetype: 'Token Furnace', roast: ['one 1', 'two 2', 'three 3'] });
  assert.match(injected.stderr, /ROAST · Token Furnace/);

  const roast = cli([...base, '--roast-prompt']);
  assert.equal(roast.status, 0);
  assert.match(roast.stdout, /^You are writing the roast card/);

  const projects = cli([...base, '--json', '--include-projects']);
  assert.ok(JSON.parse(projects.stdout).top_projects_by_tokens.some((p) => p.project === CANARY.project));

  assert.equal(cli(['--year', 'abc']).status, 1);
  assert.equal(cli(['--nope']).status, 1);
  assert.match(cli(['--help']).stdout, /Usage/);
});

test('cli: an empty home is handled gracefully', () => {
  const empty = join(home, 'empty-home');
  const res = cli(['--home', empty, '--json', '--no-open']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(JSON.parse(res.stdout).headline.total_tokens, 0);
  assert.match(res.stderr, /No AI coding activity found/);
});

test('cli: full run on this machine leaks no profile names, secrets or paths', () => {
  const stdout = execFileSync(process.execPath, [CLI, '--json', '--no-open'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' } });
  const payload = JSON.parse(stdout);
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.privacy.blocked_by_allowlist, 0);
  const low = stdout.toLowerCase();
  const profiles = readdirSync(homedir())
    .map((n) => n.match(/^\.claude[_-](.+)$/)?.[1])
    .filter((n) => n && n.length >= 4);
  for (const f of [...EXTRA_FORBIDDEN, homedir(), ...profiles]) assert.ok(!low.includes(f.toLowerCase()), `real run leaks "${f}"`);
  assert.ok(!/claudeagent_/.test(low), 'provider instance names are folded');
  assert.ok(!/sk-[a-z0-9-]{20,}/.test(low), 'nothing that looks like an API key');
  assert.equal('top_projects_by_tokens' in payload, false);
  assert.equal(payload.eras.months.length, 12);
  assert.equal(payload.values.length, 6);
});

test('security: share decoding rejects excess encoded and expanded bytes', async () => {
  await assert.rejects(decodeHash('#d=' + '.'.repeat(32_769)), /encoded size limit/);
  const limit = 262_144;
  // Two quotes count towards the JSON byte limit.
  const exact = 'a'.repeat(limit - 2);
  assert.equal(await decodeHash(await encodeHash(exact)), exact);
  await assert.rejects(decodeHash(await encodeHash(exact + 'a')), /decompressed size limit/);
});

test('security: CLI rejects unsafe viewer URLs before accessing the home directory', () => {
  for (const url of ['javascript:void(0)', 'file:///tmp/view', 'data:text/plain,test', '& calc', 'https://example.test/&calc']) {
    const result = spawnSync(process.execPath, [CLI, '--url', url, '--no-open', '--home', home], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^llm-wrapped: --url expects/);
    assert.equal(result.stdout, '');
  }
});

test('security: allowlisted filenames and directories cannot redirect reads through symlinks', async () => {
  const guard = createGuard({ home });
  const outside = join(home, 'private-fixture');
  mkdirSync(outside);
  writeFileSync(join(outside, 'secret.jsonl'), 'private fixture');
  const file = join(home, '.claude', 'alias.jsonl');
  symlinkSync(join(outside, 'secret.jsonl'), file);
  assert.throws(() => guard.readFile(file, 'test'), PrivacyError);
  assert.equal(guard.size(file), null);
  const sameRoot = join(home, '.codex', 'alias.jsonl');
  symlinkSync(join(home, '.codex', 'auth.json'), sameRoot);
  assert.throws(() => guard.readFile(sameRoot, 'test'), PrivacyError);
  const dir = join(home, '.claude', 'linked-dir');
  symlinkSync(outside, dir, 'dir');
  assert.deepEqual(guard.walk(dir), []);
  assert.equal(guard.exists(dir), false);
  await assert.rejects(guard.openDb(join(dir, 'state.sqlite'), 'test'), PrivacyError);
});
