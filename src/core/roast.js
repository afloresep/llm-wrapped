// GENERATED from src/roast.mjs by scripts/sync-web.mjs. Do not edit: change the source and re-run.
// Builds the copy-paste "Roast Me" prompt. It is generated from the aggregate payload ONLY:
// nothing in here can contain prompt text, file paths or project names (unless the user opted in
// to project names with --include-projects, in which case they are still left out of the roast).
import { humanTokens } from './util.js';

const usd = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const num = (n) => Math.round(n).toLocaleString('en-US');

/** The facts an agent may use, as plain lines. Also handy for tests: everything here is aggregate. */
export function roastFacts(p) {
  const h = p.headline;
  const { command, vibe, stack } = p.compass;
  const audit = p.prompt_audit;
  const pk = p.peak_chaos;
  const facts = [
    `Year: ${p.meta.year} (${h.active_days} active days out of ${h.days_in_period})`,
    `Total tokens: ${humanTokens(h.total_tokens)} (${h.cache_hit_rate_pct}% of input served from cache; ${humanTokens(h.output_tokens)} written by the models)`,
    `List-price value of those tokens: ${usd(h.est_api_cost_usd)}`,
    `Providers: ${p.top_providers.map((x) => `${x.label} ${x.share_pct}%`).join(', ')}`,
    `Models tried: ${h.models_used}. Top: ${p.top_models.slice(0, 3).map((m) => `${m.display_name} ${m.share_pct}%`).join(', ')}`,
    `Model eras: ${p.eras.chapters.map((c) => c.name).join(' | ')}`,
    `Human prompts: ${num(h.human_prompts)}, median length ${p.prompts.median_prompt_chars} chars, ${p.prompts.prompts_over_1000_chars} over 1,000 chars`,
    `Sub-agents spawned: ${num(h.subagents_spawned)}; tool calls run by agents: ${num(h.tool_calls)}`,
    `Impatient prompts (why / fix / still): ${num(audit.frustration.prompts_with_why_fix_or_still)}; polite prompts (please / thanks): ${num(audit.politeness.prompts_with_please_or_thanks)}`,
    `Said "please" in ${audit.ratios.please_rate_pct}% of prompts; swore in ${audit.ratios.swear_rate_pct}% (${audit.verdict.status})`,
    `Mid-flight corrections (actually / wait / stop / "no..."): ${audit.ratios.steering_rate_pct}% of prompts`,
    `Command compass: x=${command.point.x} (-10 vibe coder .. +10 micromanager), y=${command.point.y} (-10 polite .. +10 boss) -> ${command.archetype}`,
    `Vibe compass: x=${vibe.point.x} (-10 nerd .. +10 shipper), y=${vibe.point.y} (-10 touches grass .. +10 unhinged) -> ${vibe.archetype}`,
    `Stack compass: x=${stack.point.x} (-10 research / infra .. +10 SaaS / product), y=${stack.point.y} (-10 loyalist .. +10 day-1 chaser) -> ${stack.archetype}`,
    `AI values: ${p.values.map((v) => `${v.label} (${v.stat})`).join('; ')}`,
    `Longest streak: ${pk.longest_streak.days} days`,
  ];
  const rf = p.reflexes;
  if (rf) {
    if (rf.top_command) facts.push(`Most repeated whole-prompt command: "${rf.top_command.phrase}" (${num(rf.top_command.count)} times); ${rf.short_prompts_pct}% of prompts are three words or fewer`);
    facts.push(
      `Longest prompt: ${num(rf.max_chars)} chars (95% are under ${num(rf.p95_chars)}); agents ran ${rf.actions_per_prompt} tool calls per prompt`,
      `Meltdown signals: ${num(rf.all_caps_yells)} ALL-CAPS prompts, ${num(rf.panic_punctuation)} with ??? or !!!, ${num(rf.retry_loop_count)} retries (still / wrong / again), ${num(rf.rollback_count)} rollbacks (undo / revert), ${num(rf.apologies_count)} apologies`,
    );
  }
  if (pk.busiest_token_day) {
    facts.push(`Busiest day: ${pk.busiest_token_day.date}, ${humanTokens(pk.busiest_token_day.tokens)} tokens (${pk.busiest_token_day.pct_of_year}% of the year), mostly ${pk.busiest_token_day.top_model_display}`);
  }
  if (pk.longest_session) {
    facts.push(`Longest single session: ${num(pk.longest_session.messages)} model responses over ${pk.longest_session.duration_hours} hours`);
  }
  facts.push(
    `Peak prompting hour: ${String(pk.peak_hour_local).padStart(2, '0')}:00 local; ${pk.night_owl_pct_22_06}% of prompts between 22:00 and 06:00`,
    `AI uprising survival odds: ${p.survival_odds.odds_pct}%`,
  );
  return facts;
}

export const ROAST_LIMITS = { lines: 3, lineChars: 160, archetypeChars: 48 };

/** The prompt text around a list of fact lines. The browser viewer builds its facts from the share link. */
export function roastPromptFromFacts(year, facts) {
  return `You are writing the roast card for my "LLM Wrapped ${year}".

Below are aggregate statistics about how I used AI coding tools this year. They were computed
locally by a deterministic script. They are the ONLY facts you may use: do not read my files,
transcripts, shell history or logs, and do not invent numbers.

FACTS
${facts.map((f) => `- ${f}`).join('\n')}

WRITE
1. An archetype name: 2-3 plain words, title case, max ${ROAST_LIMITS.archetypeChars} characters. Blunt, like "Hands-Off Boss"
   or "Compute Goblin". Do not start with "The". Do not reuse a compass name from FACTS.
2. A roast of exactly ${ROAST_LIMITS.lines} lines, each at most ${ROAST_LIMITS.lineChars} characters. Dry and blunt: state a number
   from FACTS, then the verdict. Example: 812 subagents. 31 "please". Barely safe.
   Every line needs at least one real number from FACTS.

STYLE
- Short declarative sentences. Numbers first.
- No similes, no metaphors, no rhetorical questions, no "not X, but Y".
- No exclamation marks, no emoji, no hashtags, no em dashes.
- About my habits only: nothing about my identity, employer, projects or personal life.
  No slurs, no profanity.

Reply with ONLY this JSON, nothing before or after it:
{"archetype": "...", "roast": ["line 1", "line 2", "line 3"]}
`;
}

export function buildRoastPrompt(p) {
  return roastPromptFromFacts(p.meta.year, roastFacts(p));
}

/**
 * Validate an agent-written roast before it is injected into the payload / share link.
 * Rejects anything that looks like it leaked local data (paths, home directories, code).
 */
export function sanitizeAgentRoast(input) {
  const fail = (why) => {
    throw new Error(`invalid roast: ${why}`);
  };
  if (!input || typeof input !== 'object') fail('expected {"archetype": string, "roast": [string, string, string]}');
  const clean = (s) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : '');
  const archetype = clean(input.archetype);
  const roast = Array.isArray(input.roast) ? input.roast.map(clean).filter(Boolean) : [];
  if (!archetype) fail('missing archetype');
  if (archetype.length > ROAST_LIMITS.archetypeChars) fail(`archetype longer than ${ROAST_LIMITS.archetypeChars} characters`);
  if (roast.length !== ROAST_LIMITS.lines) fail(`roast must have exactly ${ROAST_LIMITS.lines} lines`);
  for (const line of roast) {
    if (line.length > ROAST_LIMITS.lineChars) fail(`roast line longer than ${ROAST_LIMITS.lineChars} characters`);
  }
  const leaky = /(?:^|[\s"'(])(?:~|\.{1,2})?\/[\w.-]+\/[\w./-]+|[A-Za-z]:\\|\/home\/|\/Users\/|https?:\/\/|```/;
  for (const s of [archetype, ...roast]) if (leaky.test(s)) fail('contains a path, URL or code: use the aggregate facts only');
  return { archetype, roast };
}
