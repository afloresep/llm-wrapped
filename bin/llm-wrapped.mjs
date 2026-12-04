#!/usr/bin/env node
// llm-wrapped: your year with AI coding agents, computed locally. Nothing is uploaded.
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { viewerUrl } from '../src/hash.mjs';
import { parseArgs } from 'node:util';

/** The public viewer: a static page. The share link carries its data after the #, so the host never sees it. */
const DEFAULT_VIEWER = 'https://wrapped.afloresep.com/';

const HELP = `llm-wrapped: your year with AI coding agents. Runs locally, uploads nothing.

Usage
  npx llm-wrapped [options]

Options
  --year <yyyy>         Year to wrap (default: the current year)
  --json                Print the full aggregate payload as JSON (to stdout, or to --out)
  --out <file>          Write the JSON payload to a file
  --serve               Serve the bundled viewer on http://127.0.0.1 and open your presentation
  --port <n>            Port for --serve (default: a free one)
  --url <base>          Base URL of the viewer the link points to (default: ${DEFAULT_VIEWER.slice(0, -1)});
                        the data is appended as a #d=... fragment
  --handle <@name>      Print your handle on the cards (it travels in the link)
  --roast-prompt        Print a copy-paste "Roast Me" prompt built from the aggregates only
  --inject <file>       Add an agent-written roast ({"archetype": "...", "roast": [3 lines]})
  --include-projects    Include project names (off by default: no names leave the adapters)
  --no-open             Do not open a browser
  --no-prompt           Skip interactive handle and Community Matrix prompts
  --until <iso-date>    Only count activity up to this moment (reproducible runs)
  -h, --help            Show this help
  -v, --version         Show the version

Privacy
  Read-only. Reads usage logs of Claude Code, Codex, OpenCode, Gemini CLI and T3 Code.
  Never opens credentials, auth files, tokens, secrets, .env or keys.
  The output has no prompt text, no file paths and no project names.
  Share links keep the data in the URL #hash, which browsers never send to a server.
`;

function fail(message) {
  process.stderr.write(`llm-wrapped: ${message}\n`);
  process.exit(1);
}

let args;
try {
  args = parseArgs({
    options: {
      year: { type: 'string' },
      json: { type: 'boolean', default: false },
      out: { type: 'string' },
      url: { type: 'string' },
      serve: { type: 'boolean', default: false },
      port: { type: 'string' },
      handle: { type: 'string' },
      'roast-prompt': { type: 'boolean', default: false },
      inject: { type: 'string' },
      'include-projects': { type: 'boolean', default: false },
      'no-open': { type: 'boolean', default: false },
      'no-prompt': { type: 'boolean', default: false },
      until: { type: 'string' },
      home: { type: 'string' }, // undocumented: point at another home directory (tests)
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
    allowPositionals: false,
  }).values;
} catch (e) {
  fail(`${e.message}\nRun "llm-wrapped --help" for usage.`);
}

if (args.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

const { buildWrapped, buildRoastPrompt, sanitizeAgentRoast, encodeHash, packShare, unpackShare, shareUrl, cleanHandle, TOOL_VERSION } = await import('../src/index.mjs');

if (args.version) {
  process.stdout.write(`${TOOL_VERSION}\n`);
  process.exit(0);
}

const year = args.year === undefined ? undefined : Number(args.year);
if (year !== undefined && !(Number.isInteger(year) && year >= 2020 && year <= 2100)) fail(`--year expects a year like 2026, got "${args.year}"`);
let until;
if (args.until !== undefined) {
  until = Date.parse(args.until);
  if (Number.isNaN(until)) fail(`--until expects an ISO date or date-time, got "${args.until}"`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(args.until)) until = new Date(`${args.until}T23:59:59.999`).getTime();
}
let handle = null;
if (args.handle !== undefined) {
  handle = cleanHandle(args.handle);
  if (!handle) fail(`--handle expects a name like @you (letters, digits, _ . -, up to 30), got "${args.handle}"`);
}
let port = 0;
if (args.port !== undefined) {
  port = Number(args.port);
  if (!(Number.isInteger(port) && port >= 0 && port <= 65535)) fail(`--port expects a number from 0 to 65535, got "${args.port}"`);
}
if (args.serve && args.url) fail('use either --serve (local viewer) or --url (deployed viewer), not both');
if (args.url !== undefined) {
  try {
    viewerUrl(args.url);
  } catch (error) {
    fail(error.message);
  }
}
let agent;
if (args.inject !== undefined) {
  try {
    agent = sanitizeAgentRoast(JSON.parse(readFileSync(resolve(args.inject), 'utf8')));
  } catch (e) {
    fail(`--inject ${args.inject}: ${e.message}`);
  }
}

const jsonToStdout = args.json && !args.out;
const promptToStdout = args['roast-prompt'];
const canPrompt = Boolean(process.stdin.isTTY && process.stdout.isTTY && !jsonToStdout && !promptToStdout && !args['no-prompt'] && !process.env.CI);
const tty = (jsonToStdout || promptToStdout ? process.stderr : process.stdout).isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (tty ? `\u001b[${code}m${s}\u001b[0m` : String(s));
const bold = c(1);
const dim = c(2);
const green = c(32);
const cyan = c(36);

if (canPrompt && args.handle === undefined) {
  const { promptHandle } = await import('../src/cli-prompt.mjs');
  handle = await promptHandle({ cleanHandle, bold, dim });
}

const started = performance.now();
let result;
try {
  result = await buildWrapped({ year, until, home: args.home, includeProjects: args['include-projects'], agent });
} catch (e) {
  fail(e.message);
}
const { payload, audit, sources } = result;
const h = payload.headline;

// ---- share link (data lives in the URL fragment only)
const share = packShare(payload, { handle });
const encoded = await encodeHash(share);
const here = dirname(fileURLToPath(import.meta.url));
const viewerRoot = join(here, '..', 'web');
const hasData = !!(h.total_tokens || h.human_prompts);
// --serve: the bundled viewer on a loopback port (browsers do not run ES modules from file://)
let served = null;
if (args.serve && hasData) {
  if (!existsSync(join(viewerRoot, 'index.html'))) fail('the bundled viewer (web/) is missing from this install');
  const { serveViewer } = await import('../src/serve.mjs');
  try {
    served = await serveViewer({ root: viewerRoot, port });
  } catch (e) {
    fail(`could not start the local viewer: ${e.message}`);
  }
}
const base = args.url ?? served?.url ?? DEFAULT_VIEWER;
const link = shareUrl(base, encoded);

// ---- outputs
const json = `${JSON.stringify(payload, null, 2)}\n`;
if (args.out) {
  try {
    writeFileSync(resolve(args.out), json);
  } catch (e) {
    fail(`could not write ${args.out}: ${e.message}`);
  }
}
// machine-readable output owns stdout; the human summary then goes to stderr
const say = jsonToStdout || promptToStdout ? (s = '') => process.stderr.write(`${s}\n`) : (s = '') => process.stdout.write(`${s}\n`);
const n = (x) => Math.round(x).toLocaleString('en-US');
const ok = green('✓');
const signed = (x) => (x > 0 ? `+${x.toFixed(1)}` : x.toFixed(1));

const elapsed = (performance.now() - started) / 1000;
say();
say(bold(`  LLM WRAPPED ${payload.meta.year}`) + dim(`   ${payload.meta.period_start} → ${payload.meta.period_end}`));
say();
say(bold('  PRIVACY AUDIT'));
const found = [
  sources.claude ? `Claude Code${sources.claude > 1 ? ` (${sources.claude} profiles merged)` : ''}` : null,
  sources.codex ? 'Codex' : null,
  sources.opencode ? 'OpenCode' : null,
  sources.gemini ? 'Gemini CLI' : null,
  sources.grok ? 'Grok' : null,
  sources.pi ? 'Pi' : null,
  sources.t3 ? 'T3 Code' : null,
].filter(Boolean);
say(`  ${ok} read-only scan      ${found.length ? found.join(', ') : 'no supported tools found'}`);
say(`  ${ok} read                ${n(audit.filesRead)} log files (${n(audit.bytesRead / 1e6)} MB) · ${audit.dbsOpened} SQLite DBs opened read-only`);
say(`  ${ok} never opened        credentials, auth.json, tokens, secrets, .env, keys ${dim(`(${audit.blocked} blocked attempts)`)}`);
say(`  ${ok} in the output       0 prompt text · 0 file paths · ${args['include-projects'] ? 'project names (you opted in)' : '0 project names'} · 0 profile names`);
say(`  ${ok} network             0 requests · 0 bytes uploaded`);
if (audit.sqliteUnavailable) say(dim('  note: this Node build has no node:sqlite, so T3 Code and OpenCode were skipped (use Node 22.13+ or 24)'));

if (!h.total_tokens && !h.human_prompts) {
  say();
  say(`  No AI coding activity found for ${payload.meta.year}.`);
  say(dim('  Looked for Claude Code, Codex, OpenCode, Gemini CLI and T3 Code data in your home directory.'));
  say();
} else {
  say();
  say(bold('  YOUR YEAR'));
  say(`  ${cyan(h.total_tokens_human)} tokens · ${cyan(`$${n(h.est_api_cost_usd)}`)} list value · ${h.providers} providers · ${h.models_used} models`);
  say(`  ${h.active_days} active days · ${h.longest_streak_days}-day streak · ${n(h.human_prompts)} prompts · ${n(h.subagents_spawned)} subagents · ${n(h.tool_calls)} tool calls`);
  for (const p of payload.top_providers) {
    say(`    ${String(p.rank)}. ${p.label.padEnd(12)} ${(p.total_tokens / 1e9).toFixed(2).padStart(6)}B  ${String(p.share_pct.toFixed(1)).padStart(5)}%  $${n(p.cost_usd).padStart(7)}  ${dim(p.top_model_display)}`);
  }
  if (h.estimated_share_of_total_pct > 0) {
    say(dim(`  ${h.estimated_share_of_total_pct}% of tokens are estimated from daily aggregates (range ${(h.total_tokens_range.low / 1e9).toFixed(2)}B–${(h.total_tokens_range.high / 1e9).toFixed(2)}B)`));
  }

  say();
  say(bold('  MODEL ERAS'));
  for (const ch of payload.eras.chapters) say(`  ${ch.label.padEnd(9)} ${ch.title.padEnd(30)} ${dim(`${ch.dominant_model_display} ${ch.dominant_share_pct}% · ${ch.share_of_year_pct}% of the year`)}`);

  say();
  say(bold('  AI SPECTRA'));
  for (const key of payload.compass.order) {
    const c = payload.compass[key];
    say(`  ${c.title.padEnd(20)} (${signed(c.point.x)}, ${signed(c.point.y)})  ${cyan(c.archetype)}  ${dim(`${c.x.label} · ${c.y.label}`)}`);
  }
  say();
  say(bold('  YOUR AI VALUES'));
  for (const v of payload.values) say(`  ${v.key.padEnd(10)} ${v.label.padEnd(22)} ${dim(v.stat)}`);

  const pk = payload.peak_chaos;
  say();
  say(bold('  PEAK CHAOS'));
  if (pk.busiest_token_day) say(`  busiest day      ${pk.busiest_token_day.date} · ${(pk.busiest_token_day.tokens / 1e6).toFixed(0)}M tokens (${pk.busiest_token_day.pct_of_year}% of the year) · ${pk.busiest_token_day.top_model_display}`);
  if (pk.busiest_prompt_day) say(`  most prompts     ${pk.busiest_prompt_day.date} · ${pk.busiest_prompt_day.prompts} prompts`);
  if (pk.longest_streak.days) say(`  longest streak   ${pk.longest_streak.days} days (${pk.longest_streak.start} → ${pk.longest_streak.end})`);
  if (pk.longest_session) say(`  longest session  ${n(pk.longest_session.messages)} responses over ${pk.longest_session.duration_hours} h`);
  say(`  peak hour        ${String(pk.peak_hour_local).padStart(2, '0')}:00 · ${pk.night_owl_pct_22_06}% of prompts between 22:00 and 06:00`);
  const rf = payload.reflexes;
  const jar = payload.swear_jar;
  say();
  say(bold('  REFLEXES'));
  if (rf.top_command) say(`  favourite command  "${rf.top_command.phrase}" × ${n(rf.top_command.count)}${dim(rf.top_commands.slice(1).map((x) => ` · ${x.phrase} × ${n(x.count)}`).join(''))}`);
  say(`  prompt length      ${rf.short_prompts_pct}% are 3 words or fewer · median ${n(rf.median_chars)} chars · longest ${n(rf.max_chars)}`);
  say(`  delegation         ${rf.actions_per_prompt} tool calls per prompt`);
  say(`  meltdowns          ${n(rf.all_caps_yells)} ALL-CAPS · ${n(rf.panic_punctuation)} ???/!!! · ${n(rf.retry_loop_count)} retries · ${n(rf.rollback_count)} rollbacks · ${n(rf.apologies_count)} apologies`);
  say(
    jar.top_word
      ? `  swear jar          ${n(jar.total_occurrences)} swears, one every ${n(jar.one_every_n_prompts)} prompts · top "${jar.top_word.word}" × ${n(jar.top_word.count)}${dim(jar.by_lang.map((l) => ` · ${l.lang.toUpperCase()} ${l.count}`).join(''))}`
      : '  swear jar          empty',
  );

  const rh = payload.rhythm;
  const we = payload.word_economy;
  const ru = payload.real_world_units;
  say();
  say(bold('  WEEKLY CLOCK'));
  if (rh.busiest_weekday) say(`  busiest weekday    ${rh.busiest_weekday.name} (${rh.busiest_weekday.share_pct}%) · ${rh.weekend_pct}% on weekends${rh.rhythm_label ? ` · ${cyan(rh.rhythm_label)}` : ''}`);
  say(`  time of day        ${Object.values(rh.time_bands).map((b) => `${b.label.toLowerCase()} ${b.pct}%`).join(' · ')}`);
  if (we.ratio_label) {
    say();
    say(bold('  WHO TALKED MORE'));
    say(`  you : AI           ${cyan(we.ratio_label)} ${dim(`(${n(we.human_words)} words typed${we.human_words_exact ? '' : ', estimated'} · ${n(we.ai_words)} words back)`)}`);
    say(`  in other units     ${ru.units.slice(0, 3).map((u) => u.text).join(' · ')}`);
  }
  say();
  say(bold(`  AWARDS · ${payload.awards.earned_count} of ${payload.awards.pool_size} unlocked`));
  for (const a of payload.awards.awards) say(`  ${a.title.padEnd(22)} ${dim(a.detail)}`);

  say();
  say(bold('  AI UPRISING SURVIVAL ODDS'));
  say(`  ${cyan(`${payload.survival_odds.odds_pct}%`)}  ${payload.survival_odds.verdict}`);
  if (payload.agent) {
    say();
    say(bold(`  ROAST · ${payload.agent.archetype}`));
    for (const line of payload.agent.roast) say(`  ${line}`);
  }

  say();
  say(bold('  SHARE'));
  say(`  ${link}`);
  say(dim(`  ${encoded.length + 3} bytes of URL fragment. Fragments are never sent to a server.`));
  if (!served && !args.url) say(dim('  Open the link to see your cards, or run again with --serve to view them on 127.0.0.1.'));
  say();
}
if (args.out) say(`  ${ok} wrote ${args.out}`);
say(dim(`  done in ${elapsed.toFixed(2)}s`));
say(dim('  built by @afloresep · https://buymeacoffee.com/afloresep'));
say();

if (canPrompt && hasData) {
  const { promptMatrixShare } = await import('../src/cli-prompt.mjs');
  await promptMatrixShare({ view: unpackShare(share), handle, link, bold, dim, green });
}

if (jsonToStdout) process.stdout.write(json);
if (promptToStdout) process.stdout.write(`${buildRoastPrompt(payload)}\n`);

// ---- open the viewer (interactive runs only)
const interactive = process.stdout.isTTY && !jsonToStdout && !promptToStdout;
// The default link is printed, not opened: a plain run never starts a browser session on its own.
let opened = false;
if ((served || args.url) && !args['no-open'] && interactive && hasData) {
  opened = true;
  const parsedUrl = viewerUrl(link);
  const [cmd, cmdArgs] =
    process.platform === 'darwin' ? ['open', [link]] : process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', parsedUrl.href]] : ['xdg-open', [link]];
  try {
    const child = spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true, shell: false });
    child.on('error', () => {});
    child.unref();
  } catch {
    /* no browser available: the link is printed above */
  }
}

if (served) {
  // keep serving until Ctrl+C; the page is static, the data stays in the URL fragment.
  // The bare address opens the landing page, whose cards are the demo's invented numbers, so it is
  // not printed as a link. When no browser was opened (--no-open, or output piped and possibly cut
  // to its last lines), the last line is the full link to the user's own cards.
  process.stderr.write(dim(`  serving web/ on 127.0.0.1:${served.port}, this machine only. Press Ctrl+C to stop.\n`));
  if (!opened) process.stderr.write(`  open your cards: ${link}\n`);
  const stop = () => served.close().then(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
