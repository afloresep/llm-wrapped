// GENERATED from src/compass.mjs by scripts/sync-web.mjs. Do not edit: change the source and re-run.
// Deterministic "AI Spectra": three 2D compasses, six value pills and the uprising survival odds.
// Every score is a pure function of the aggregate metrics passed in, and every result carries the
// metrics it was computed from, so each placement can be checked by hand.
import { clamp } from './util.js';

const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const per100 = (a, n) => (n > 0 ? (100 * a) / n : 0);
const score = (unit) => r1(10 * clamp(unit, -1, 1));

/** 0..1: how much of the work is handed to agents (tool calls per prompt, sub-agents per 100 prompts). */
export function delegationIndex({ prompts, toolCalls, subagents }) {
  if (!prompts) return 0;
  const tools = clamp(Math.log10(1 + toolCalls / prompts) / Math.log10(21), 0, 1); // 20 tool calls/prompt = max
  const swarm = clamp(per100(subagents, prompts) / 20, 0, 1); // 20 sub-agents per 100 prompts = max
  return 0.5 * tools + 0.5 * swarm;
}

// ----------------------------------------------------------------------------- Compass A
/**
 * X: -10 Vibe Coder  <->  +10 Micromanager.
 *   50%  prompt length   median chars on a log scale: 180 = neutral, 400+ = +1, ~80 = -1
 *   35%  delegation      1 - 2 * delegationIndex (lots of agents and tool calls pull left)
 *   20%  steering        prompts with actually / wait / stop / leading "no" per 100, 10+ = full pull right
 */
export function vibeVsMicro(m) {
  const length = m.prompts ? clamp(Math.log(Math.max(m.medianPromptChars, 1) / 180) / Math.log(400 / 180), -1, 1) : 0;
  const index = delegationIndex(m);
  const delegation = m.prompts ? 1 - 2 * index : 0;
  const steeringPct = per100(m.steeringPrompts, m.prompts);
  const steering = clamp(steeringPct / 10, 0, 1);
  const value = score(0.5 * length + 0.35 * delegation + 0.2 * steering);
  return {
    key: 'vibe_vs_micro',
    score: value,
    min_label: 'Vibe Coder',
    max_label: 'Micromanager',
    label: value < 0 ? 'Vibe Coder' : 'Micromanager',
    components: { length: r3(length), delegation: r3(delegation), steering: r3(steering) },
    weights: { length: 0.5, delegation: 0.35, steering: 0.2 },
    metrics: {
      median_prompt_chars: m.medianPromptChars,
      tool_calls_per_prompt: r2(m.prompts ? m.toolCalls / m.prompts : 0),
      subagents_per_100_prompts: r2(per100(m.subagents, m.prompts)),
      delegation_index: r3(index),
      steering_rate_pct: r2(steeringPct),
    },
  };
}

/**
 * Y: +10 Boss  <->  -10 Polite.
 *   50%  impatient:polite   log2 of (why|fix|still prompts : please|thanks prompts); 16:1 = +1, 1:16 = -1
 *   30%  please rate        0 per 100 prompts = +1, 5 = neutral, 10+ = -1
 *   20%  swear rate         0% = -1, 1% = neutral, 2%+ = +1
 */
export function bossVsPolite(m) {
  const ratio = (m.impatientPrompts + 1) / (m.politePrompts + 1);
  const impatience = m.prompts ? clamp(Math.log2(ratio) / 4, -1, 1) : 0;
  const pleasePer100 = per100(m.pleasePrompts, m.prompts);
  const please = m.prompts ? clamp(1 - pleasePer100 / 5, -1, 1) : 0;
  const swearPct = per100(m.swearPrompts, m.prompts);
  const swears = m.prompts ? clamp(swearPct - 1, -1, 1) : 0;
  const value = score(0.5 * impatience + 0.3 * please + 0.2 * swears);
  return {
    key: 'boss_vs_polite',
    score: value,
    min_label: 'Polite',
    max_label: 'Boss',
    label: value >= 0 ? 'Boss' : 'Polite',
    components: { impatience: r3(impatience), please: r3(please), swears: r3(swears) },
    weights: { impatience: 0.5, please: 0.3, swears: 0.2 },
    metrics: {
      impatient_prompts: m.impatientPrompts,
      polite_prompts: m.politePrompts,
      impatient_to_polite_ratio: r1(m.impatientPrompts / Math.max(m.politePrompts, 1)),
      please_per_100_prompts: r2(pleasePer100),
      swear_rate_pct: r2(swearPct),
    },
  };
}

// ----------------------------------------------------------------------------- shared X of vibe and stack
/**
 * X: -10 Nerd (research / infra)  <->  +10 Shipper (SaaS / product).
 * (saas - science) / (saas + science + 10) over prompts that hit each fixed vocabulary.
 */
export function nerdVsSaas(m) {
  const sci = m.sciencePrompts;
  const saas = m.saasPrompts;
  const value = score((saas - sci) / (saas + sci + 10));
  return {
    key: 'nerd_vs_saas',
    score: value,
    min_label: 'Nerd',
    max_label: 'Shipper',
    label: value < 0 ? 'Nerd' : 'Shipper',
    metrics: {
      science_systems_prompts: sci,
      saas_product_prompts: saas,
      science_share_pct: r1(per100(sci, sci + saas)),
    },
  };
}

/** exp(Shannon entropy): the "effective number" of equally used providers. */
export function effectiveCount(shares) {
  const total = shares.reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  let h = 0;
  for (const s of shares) {
    const p = s / total;
    if (p > 0) h -= p * Math.log(p);
  }
  return Math.exp(h);
}

// ----------------------------------------------------------------------------- vibe Y
/**
 * Y: +10 Unhinged  <->  -10 Touches Grass. All four parts are log scales clamped to [-1, 1].
 *   35%  tokens      total tokens: 100M = -1, 1B = neutral, 10B+ = +1
 *   25%  session     the longest session, mean of two halves:
 *                      turns (model responses): 30 = -1, 300 = neutral, 3,000+ = +1
 *                      active hours (gaps under 30 min): 1 = -1, 4 = neutral, 16+ = +1
 *   20%  streak      longest run of consecutive active days: 7 = neutral, 30+ = +1
 *   20%  subagents   sub-agents spawned: 0 = -1, ~30 = neutral, 1,000+ = +1
 */
export function unhingedVsGrass(m) {
  const totalTokens = m.totalTokens ?? 0;
  const turnCount = m.longestSessionTurns ?? 0;
  const activeHours = m.longestSessionHours ?? 0;
  const streakDays = m.longestStreakDays ?? 0;
  const spawned = m.subagents ?? 0;
  const unit = (x) => clamp(x, -1, 1);
  const tokens = totalTokens > 0 ? unit(Math.log10(totalTokens) - 9) : -1;
  const turns = turnCount > 0 ? unit(Math.log10(turnCount / 300)) : -1;
  const hours = activeHours > 0 ? unit(Math.log2(activeHours / 4) / 2) : -1;
  const session = (turns + hours) / 2;
  const streak = streakDays > 0 ? unit(Math.log(streakDays / 7) / Math.log(30 / 7)) : -1;
  const subagents = unit(Math.log10(1 + spawned) / 1.5 - 1);
  const value = score(0.35 * tokens + 0.25 * session + 0.2 * streak + 0.2 * subagents);
  return {
    key: 'unhinged_vs_grass',
    score: value,
    min_label: 'Touches Grass',
    max_label: 'Unhinged',
    label: value >= 0 ? 'Unhinged' : 'Touches Grass',
    components: { tokens: r3(tokens), session: r3(session), streak: r3(streak), subagents: r3(subagents) },
    weights: { tokens: 0.35, session: 0.25, streak: 0.2, subagents: 0.2 },
    metrics: {
      total_tokens: totalTokens,
      longest_session_turns: turnCount,
      longest_session_active_hours: activeHours,
      longest_streak_days: streakDays,
      subagents_spawned: spawned,
    },
  };
}

// ----------------------------------------------------------------------------- stack Y
/**
 * Y: +10 Day-1 Chaser  <->  -10 Loyalist.
 *   60%  distinct models tried   log2 scale: 1 model = -1, ~6 = neutral, 32+ = +1
 *   40%  provider diversity      effective providers (exp of Shannon entropy): 1 = -1, 2 = neutral, 3+ = +1
 */
export function hopperVsLoyal(m) {
  const models = m.modelsTried;
  const variety = models > 0 ? clamp((2 * Math.log2(models)) / 5 - 1, -1, 1) : 0;
  const eff = effectiveCount(m.providerShares);
  const total = m.providerShares.reduce((a, b) => a + b, 0);
  const hhi = total > 0 ? m.providerShares.reduce((a, s) => a + (s / total) ** 2, 0) : 1;
  const diversity = total > 0 ? clamp(eff - 2, -1, 1) : 0;
  const value = score(0.6 * variety + 0.4 * diversity);
  return {
    key: 'hopper_vs_loyal',
    score: value,
    min_label: 'Loyalist',
    max_label: 'Day-1 Chaser',
    label: value >= 0 ? 'Day-1 Chaser' : 'Loyalist',
    components: { variety: r3(variety), diversity: r3(diversity) },
    weights: { variety: 0.6, diversity: 0.4 },
    metrics: {
      models_tried: models,
      providers_used: m.providerShares.filter((s) => s > 0).length,
      effective_providers: r2(eff),
      provider_herfindahl: r3(hhi),
      top_provider_share_pct: r1(total > 0 ? (100 * Math.max(...m.providerShares)) / total : 0),
    },
  };
}

// ----------------------------------------------------------------------------- the three compasses
export const COMPASS_KEYS = ['command', 'vibe', 'stack'];

const COMPASSES = {
  command: {
    title: 'Command × Workflow',
    labels: { top: 'BOSS', bottom: 'POLITE', left: 'VIBE CODER', right: 'MICROMANAGER' },
    quadrants: { 'top-left': 'Hands-Off Boss', 'top-right': 'Backseat Driver', 'bottom-left': 'Chill Delegator', 'bottom-right': 'Anxious Senior' },
  },
  vibe: {
    title: 'Vibe Check',
    labels: { top: 'UNHINGED', bottom: 'TOUCHES GRASS', left: 'NERD', right: 'SHIPPER' },
    quadrants: { 'top-left': 'Compute Goblin', 'top-right': 'MRR Demon', 'bottom-left': 'Healthy Academic', 'bottom-right': 'Weekend Indie' },
  },
  stack: {
    title: 'Stack × Loyalty',
    labels: { top: 'DAY-1 CHASER', bottom: 'LOYALIST', left: 'RESEARCH / INFRA', right: 'SAAS / PRODUCT' },
    quadrants: { 'top-left': 'SOTA Chaser', 'top-right': 'Hype Shipper', 'bottom-left': 'Purist', 'bottom-right': 'One-Stack Indie' },
  },
};

/** A score of exactly 0 falls on the right / top side. */
export const quadrantOf = (x, y) => `${y >= 0 ? 'top' : 'bottom'}-${x < 0 ? 'left' : 'right'}`;

function plot(key, x, y) {
  const quadrant = quadrantOf(x.score, y.score);
  return { ...COMPASSES[key], x, y, point: { x: x.score, y: y.score }, quadrant, archetype: COMPASSES[key].quadrants[quadrant] };
}

/** All three compasses, keyed as in COMPASS_KEYS. `vibe` and `stack` share the nerd_vs_saas X axis. */
export function buildCompass(m) {
  const domain = nerdVsSaas(m);
  return {
    scale: { min: -10, max: 10 },
    order: COMPASS_KEYS,
    command: plot('command', vibeVsMicro(m), bossVsPolite(m)),
    vibe: plot('vibe', domain, unhingedVsGrass(m)),
    stack: plot('stack', domain, hopperVsLoyal(m)),
  };
}

// ----------------------------------------------------------------------------- six values
const pick = (value, steps, fallback) => {
  for (const [limit, label] of steps) if (value < limit) return label;
  return fallback;
};
const fmt = (n) => Math.round(n).toLocaleString('en-US');

/** Six "Your AI Values" pills: a label plus the one real number behind it. */
export function buildValues(m, compass) {
  const a = compass.command;
  const b = compass.stack;
  const ratio = a.y.metrics.impatient_to_polite_ratio;
  const swearPct = a.y.metrics.swear_rate_pct;
  const index = a.x.metrics.delegation_index;
  const hits = m.sciencePrompts + m.saasPrompts;
  return [
    {
      key: 'command',
      label: pick(a.y.score, [[-6, 'Saintly Collaborator'], [-2, 'Polite Partner'], [2, 'Even-Keeled'], [7.5, 'Impatient Boss']], 'Tyrant'),
      stat: m.politePrompts ? `${Math.round(ratio)}:1 ratio` : `${fmt(m.impatientPrompts)} demands, 0 thanks`,
      detail: 'impatient (why / fix / still) to polite (please / thanks) prompts',
      score: a.y.score,
    },
    {
      key: 'workflow',
      label: m.subagents >= 100 || index >= 0.6 ? 'Swarm Delegator' : index >= 0.3 ? 'Agent Wrangler' : 'Hands-On Pilot',
      stat: m.subagents > 0 ? `${fmt(m.subagents)} subagents` : `${fmt(m.toolCalls)} tool calls`,
      detail: 'sub-agents spawned and tool calls run per prompt',
      score: a.x.score,
    },
    {
      key: 'domain',
      label: hits
        ? pick(b.x.score, [[-6, 'Deep Science Nerd'], [-2, 'Systems Tinkerer'], [2, 'Full-Spectrum Builder'], [6, 'Product Hacker']], 'SaaS Chad')
        : 'Undeclared',
      stat: hits ? `${Math.round(b.x.metrics.science_share_pct)}% science` : 'no signal',
      detail: 'science / systems vs SaaS / product vocabulary in prompts',
      score: b.x.score,
    },
    {
      key: 'loyalty',
      label: pick(b.y.score, [[-5, 'Monogamous'], [0, 'Creature of Habit'], [5, 'Model Curious']], 'Model Hopper'),
      stat: `${m.modelsTried} ${m.modelsTried === 1 ? 'model' : 'models'}`,
      detail: 'distinct models tried and how evenly providers are used',
      score: b.y.score,
    },
    {
      key: 'verbosity',
      label: pick(m.medianPromptChars, [[120, 'Surgical'], [300, 'Concise'], [800, 'Thorough']], 'Novelist'),
      stat: `${fmt(m.medianPromptChars)} chars median`,
      detail: 'median prompt length',
      score: r1(a.x.components.length * 10),
    },
    {
      key: 'profanity',
      label: m.swearPrompts === 0 ? 'Spotless' : pick(swearPct, [[0.5, 'Surprisingly Civil'], [2, 'Occasional Offender']], 'Menace'),
      stat: `${swearPct}% swears`,
      detail: 'share of prompts containing a swear word',
      score: r1(a.y.components.swears * 10),
    },
  ];
}

// ----------------------------------------------------------------------------- survival odds
/**
 * Odds of surviving the AI uprising, 0-99%.
 *   20 base
 * + 35 x politeness   (please|thanks prompts per 100; 8+ = full marks)
 * + 25 x civility     (1 - swear rate / 2%)
 * + 19 x delegation   (delegationIndex: you gave the machines jobs)
 */
export function survivalOdds(m) {
  const politePct = per100(m.politePrompts, m.prompts);
  const swearPct = per100(m.swearPrompts, m.prompts);
  const politeness = clamp(politePct / 8, 0, 1);
  const civility = m.prompts ? 1 - clamp(swearPct / 2, 0, 1) : 0;
  const delegation = delegationIndex(m);
  const odds = clamp(Math.round(20 + 35 * politeness + 25 * civility + 19 * delegation), 0, 99);

  const count = (n, one, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
  const said = `${fmt(m.pleasePrompts)} "please"`;
  let verdict;
  if (odds >= 85) verdict = `${count(m.politePrompts, 'polite prompt')}. ${count(m.swearPrompts, 'swear')}. Safe.`;
  else if (odds >= 65) verdict = `${count(m.subagents, 'subagent')}. ${count(m.politePrompts, 'polite prompt')}. Probably safe.`;
  else if (odds >= 45) verdict = politeness < 0.25 ? `${count(m.subagents, 'subagent')}. ${said}. Barely safe.` : `${count(m.politePrompts, 'polite prompt')}. ${count(m.swearPrompts, 'swear')}. Coin flip.`;
  else if (odds >= 25) verdict = `${count(m.impatientPrompts, 'demand')}. ${count(m.politePrompts, 'thank-you')}. Flagged.`;
  else verdict = `${count(m.swearPrompts, 'swear')}. ${said}. Not safe.`;

  return {
    odds_pct: odds,
    verdict,
    components: { base: 20, politeness: r1(35 * politeness), civility: r1(25 * civility), delegation: r1(19 * delegation) },
    metrics: {
      polite_prompts_per_100: r2(politePct),
      swear_rate_pct: r2(swearPct),
      delegation_index: r3(delegation),
      subagents: m.subagents,
    },
    formula: '20 + 35*min(polite per 100 / 8, 1) + 25*(1 - min(swear% / 2, 1)) + 19*delegation index, capped at 99',
  };
}
