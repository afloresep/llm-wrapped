# LLM Wrapped

Your year with AI coding agents: tokens, model eras, three personality compasses, a swear jar,
your reflexes under pressure and your odds of surviving the AI uprising. Computed on your machine in about a second.

```bash
npx llm-wrapped            # the numbers in your terminal, plus a link to your twelve cards
npx llm-wrapped --serve    # the same cards on 127.0.0.1, without leaving your machine
```

Viewer: <https://wrapped.afloresep.com> · Source: <https://github.com/afloresep/llm-wrapped>

**0 bytes uploaded.** No account, no backend, no dependencies. The share link carries its data in
the URL `#hash`, which browsers never send anywhere.

```
  LLM WRAPPED 2026   2026-01-01 → 2026-12-03

  PRIVACY AUDIT
  ✓ read-only scan      Claude Code (2 profiles merged), Codex, OpenCode, T3 Code
  ✓ read                412 log files (903 MB) · 3 SQLite DBs opened read-only
  ✓ never opened        credentials, auth.json, tokens, secrets, .env, keys (0 blocked attempts)
  ✓ in the output       0 prompt text · 0 file paths · 0 project names · 0 profile names
  ✓ network             0 requests · 0 bytes uploaded

  YOUR YEAR
  6.21B tokens · $4,870 list value · 3 providers · 17 models
  188 active days · 21-day streak · 3,912 prompts · 240 subagents · 31,507 tool calls

  MODEL ERAS
  Jan–May   Opus 4.7 Era
  Jun–Oct   Opus 5 Era
  Nov–Dec   Multi-Engine Era

  AI SPECTRA
  Command × Workflow   (-4.1, +5.6)  Hands-Off Boss
  Vibe Check           (-6.0, +6.4)  Compute Goblin
  Stack × Loyalty      (-6.0, +7.2)  SOTA Chaser

  REFLEXES
  favourite command  "continue" × 212 · yes × 97 · fix × 41
  prompt length      31.4% are 3 words or fewer · median 85 chars · longest 48,112
  delegation         8.1 tool calls per prompt
  meltdowns          6 ALL-CAPS · 23 ???/!!! · 418 retries · 57 rollbacks · 12 apologies
  swear jar          38 swears, one every 124 prompts · top "wtf" × 14 · EN 31 · ES 7

  AI UPRISING SURVIVAL ODDS
  57%  240 subagents. 19 "please". Barely safe.
```

## What it reads

| Tool | Source (read-only) |
| --- | --- |
| Claude Code | `~/.claude` and every extra profile `~/.claude_*` / `~/.claude-*`, merged into one "Claude" |
| Codex CLI | `~/.codex/sessions`, `~/.codex/archived_sessions`, `~/.codex/history.jsonl` |
| OpenCode | `~/.local/share/opencode/opencode.db` |
| Gemini CLI | `~/.gemini/tmp/*/chats/session-*.json` (best effort) |
| Grok | `~/.grok/agent-host/sessions/*/usage.json` (token ledger) and `~/.grok/sessions/*/prompt_history.jsonl` (counts only) |
| Pi | `~/.pi/agent/sessions/**/*.jsonl` (per-message token usage; counts only, no prompt text) |
| T3 Code | `~/.t3/userdata/statev2.sqlite`: agent runs, sub-agents, tool calls, prompts, and tokens for providers with no log of their own (Antigravity) |

Missing tools are skipped. Cursor only appears when driven through T3 Code. The editor database stays closed. It stores credentials, and its bubble token counters are not a per-turn ledger.

## Privacy guarantees

These are enforced in code (`src/fsguard.mjs`) and checked by the test suite.

- **Read-only.** Files are only read; SQLite databases are opened with `readOnly: true` and only
  `SELECT` statements on an allowlist of tables are accepted.
- **Hard-coded allowlist.** Only usage logs can be opened: `*.jsonl` transcripts,
  `stats-cache.json`, `usage.json`, `session-*.json`, the three known SQLite stores. Everything else throws, and anything whose
  name looks like a credential (`.credentials.json`, `auth.json`, tokens, secrets, `.env`, keys)
  is rejected even if a rule would otherwise allow it.
- **Aggregates only.** The output has no prompt text, no file paths and no project or repository
  names. Prompts are scanned in memory to count words; only the counts are kept.
- **Fixed word lists.** The swear jar and the "favourite command" can only ever name an entry of
  a list hard-coded in `src/prompts.mjs` (`yes`, `continue`, `fix it`, ...). A prompt counts as a
  command only when its whole text equals one of them, so nothing you typed can end up in the output.
- **Profiles are merged.** Multiple accounts of one vendor are folded into that provider
  (`Claude`, `Codex`, `Antigravity`, `OpenCode`, `Gemini`, `Grok`, `Pi`, `Cursor`). Profile and account names
  are never written.
- **No network.** The CLI makes zero requests. Prices come from a snapshot bundled in the package.
- **Share links are URL fragments.** `#d=...` is `base64url(deflate-raw(JSON))` of a summary
  under 2 KB, decoded by the viewer in your browser. By default the link points at
  `https://wrapped.afloresep.com`, a static page: the host sees a request for the page and nothing
  after the `#`.

Project names are the one opt-in: `--include-projects` adds your top projects by tokens.

## Usage

```
npx llm-wrapped [options]

  --year <yyyy>         Year to wrap (default: the current year)
  --json                Print the full aggregate payload as JSON (to stdout, or to --out)
  --out <file>          Write the JSON payload to a file
  --serve               Serve the bundled viewer on http://127.0.0.1 and open your presentation
  --port <n>            Port for --serve (default: a free one)
  --url <base>          Base URL of the viewer the link points to (default: https://wrapped.afloresep.com);
                        the data is appended as a #d=... fragment
  --handle <@name>      Print your handle on the cards (it travels in the link)
  --roast-prompt        Print a copy-paste "Roast Me" prompt built from the aggregates only
  --inject <file>       Add an agent-written roast ({"archetype": "...", "roast": [3 lines]})
  --include-projects    Include project names (off by default)
  --no-open             Do not open a browser
  --until <iso-date>    Only count activity up to this moment (reproducible runs)
```

Requires Node 22 or newer and nothing else. The SQLite sources (T3 Code, OpenCode) use the
built-in `node:sqlite`, available without flags from Node 22.13; on older 22.x they are skipped.

```bash
npx llm-wrapped --handle @you                         # prints https://wrapped.afloresep.com/#d=...
npx llm-wrapped --serve --handle @you                 # your cards on 127.0.0.1, Ctrl+C to stop
npx llm-wrapped --url https://you.github.io/wrapped/  # a link to your own deployed viewer
npx llm-wrapped --json --out wrapped.json --no-open   # the full payload, for your own charts
npx llm-wrapped --roast-prompt | pbcopy               # paste into any chat model
```

A plain run prints the share link and does not open a browser. `--serve` and `--url` open it,
unless you pass `--no-open`. When `--serve` opens nothing (`--no-open`, or output piped rather than a
terminal), it ends with the full link to your cards: the bare `127.0.0.1` address shows the demo.

## The viewer: twelve cards, one static folder

`web/` is the whole presentation: plain HTML, CSS and ES modules, self-hosted fonts, no build
step and no backend. It reads `#d=...` from the URL, draws the cards in the browser and exports
them as 2x PNGs, also in the browser.

| | Card | Notes |
| --- | --- | --- |
| 1 | Compute receipt | providers, tokens, list value, the `CERTIFIED <ARCHETYPE>` stamp |
| 2 | Model eras | stacked monthly tokens, one callout per era |
| 3 | Your reflexes | the prompt you repeat most, tool calls per prompt, retries, rollbacks |
| 4 | How you talked to machines | polite against impatient, apologies, yells, the swear jar |
| 5 | Peak day and year heatmap | busiest day, every day of the year as a dot, the longest streak |
| 6 | Your weekly clock | prompts by weekday, the four blocks of the day, a two-word rhythm label |
| 7 | Who talked more? | words you typed against words written back, as one ratio |
| 8 | In real-world units | the year as Spotify Premium, nonstop reading, typing and War & Peace |
| 9 | Your AI compass | three compasses, switchable: Command, Vibe, Stack |
| 10 | Your awards | the top four of twenty awards, each with the number that earned it |
| 11 | Survival odds and agent roast | the odds, plus a roast you can paste from your own agent |
| 12 | Summary | one 4:5 poster (1080 x 1350) for a single post |

Every card has a light and a dark version. Story mode shows one card at a time (arrow keys,
swipe, or the progress bar); Share Studio shows all twelve with a download button each and a
"Download all" zip of 15 PNGs (the twelve cards, the two other compasses, the summary in both themes).

**Run it locally.** Browsers refuse to load ES modules from `file://`, so the CLI ships a tiny
loopback server:

```bash
npx llm-wrapped --serve      # prints http://127.0.0.1:<port>/#d=... and opens it
```

**Deploy it (Cloudflare Pages, about 30 seconds).** `web/` is the whole site: no build, no
functions, no environment variables. Static requests on Pages are free and unmetered, so it costs $0.

1. Cloudflare dashboard → Workers & Pages → Create → Pages → Connect to Git, and pick
   `afloresep/llm-wrapped`.
2. Framework preset: *None*. Build command: leave empty. Build output directory: `web`. Deploy.
3. In the new project: Custom domains → Set up a custom domain → `wrapped.afloresep.com`. With
   the zone on Cloudflare the CNAME record is added for you.

Without Git, from a checkout:

```bash
npx wrangler pages deploy web --project-name llm-wrapped
```

`web/_headers` ships with the folder: `nosniff` and `no-referrer` on every response, and a
one-year immutable cache on `/fonts/*`.

Any other static host works the same way (GitHub Pages: `git subtree push --prefix web origin
gh-pages`; Vercel: *Root Directory* `web`, no build command). Point the CLI at your own copy with
`--url`:

```bash
npx llm-wrapped --url https://<you>.github.io/<repo>/ --handle @you
```

**Publish the CLI.**

```bash
node --test                 # everything green first
npm publish --access public # ships bin/, src/, skills/, web/, README.md, LICENSE
npx llm-wrapped             # the published package, from any machine
```

The host only ever sees a request for the static page. Everything after `#` stays in the browser.

**No CLI?** The landing page has an interactive demo, and it opens a ChatGPT or Claude.ai data
export (`conversations.json`, or the `.zip` it comes in) directly in the tab. Exports have no
token counts, so those cards count messages and words instead. The file is parsed in the page
with the same word lists as the CLI; nothing is uploaded.

**On a phone?** The landing page has a "Copy prompt for ChatGPT / Claude" button. Paste the prompt
into either app, paste the JSON it answers back into the page, and the cards open at once. The
assistant answers from its memory of your chats, so these numbers are its own estimates: every
such card prints "From chat memory" and leaves out whatever a memory cannot know (tokens, words,
streaks, the heatmap). The reply is parsed in the tab (`parsePromptReply` in
`web/src/web-import.js`): every field is validated and clamped, and nothing is uploaded.

**Story mode** puts two or three sentences of commentary next to each card and asks three
guess-first questions (models used, tone, compass quadrant) before cards 2, 4 and 9. A link to one
card (`&card=4`), the Share Studio and `?quiz=0` skip the questions. None of it is part of a card:
the PNGs are the cards alone.

## What you get

The payload (`schemaVersion: 1`) contains, among others:

- `headline`, `providers_merged`, `models`, `cost`: tokens by provider and model, cache hit
  rate, list-price value.
- `eras`: tokens per month across the top six models plus `Other` (ready for a streamgraph), and
  3–4 auto-named chapters such as `Jun–Oct · Opus 5 Era`, derived from each month's
  dominant model.
- `compass`: three 2D compasses (`compass.order` lists them: `command`, `vibe`, `stack`), each
  axis a score from -10 to +10 with the real metrics behind it.
  - `command`: Vibe Coder ↔ Micromanager (median prompt length, tool calls and sub-agents per
    prompt, mid-flight corrections) × Polite ↔ Boss (impatient-to-polite ratio, "please" per 100
    prompts, swear rate). Quadrants: Hands-Off Boss, Backseat Driver, Chill Delegator,
    Anxious Senior.
  - `vibe`: Nerd ↔ Shipper (fixed vocabularies, hit counts only) × Touches Grass ↔ Unhinged
    (total tokens, longest session, longest streak, sub-agents spawned, all on log scales).
    Quadrants: Compute Goblin, MRR Demon, Healthy Academic, Weekend Indie.
  - `stack`: Research / Infra ↔ SaaS / Product (the same X as `vibe`) × Loyalist ↔ Day-1 Chaser
    (distinct models, provider entropy). Quadrants: SOTA Chaser, Hype Shipper, Purist,
    One-Stack Indie.
- `values`: six pills (command, workflow, domain, loyalty, verbosity, profanity), each a label
  plus the one number behind it.
- `peak_chaos`: busiest day and its top model, busiest prompt day, longest streak, longest
  session, 24-hour prompt distribution, night-owl share.
- `heatmap`: the whole year as one digit per day (`levels`, 365 or 366 characters: `0` =
  inactive, `1`–`4` = quartile of that day's tokens), plus the day index of the peak day and of
  the longest streak. Ready for a year-in-dots grid.
- `reflexes`: the most repeated whole-prompt commands (`top_command`, `top_commands`), share of
  prompts of three words or fewer, median / p95 / longest prompt, tool calls per prompt, and the
  meltdown counters: ALL-CAPS yells, `???` / `!!!`, retries, rollbacks, apologies.
- `swear_jar`: total swears, one every N prompts, the top word and a per-language ranking over
  about 80 word families (well over 100 spellings) in EN/ES/FR/DE/PT/IT. Code blocks are skipped
  and look-alikes such as `class`, `shell`, `tf`, "garbage collector" or `no-useless-escape`
  do not count.
- `rhythm`: prompts per weekday and per block of the day (morning, afternoon, evening, night),
  the busiest weekday, the weekend share, the peak hour and a label such as `Daylight Grinder`.
- `word_economy`: words typed against words written back and their ratio. Words typed are an
  estimate from the median prompt length unless an export counted them; `human_words_basis` says which.
- `real_world_units`: the list-price value in months of Spotify Premium, the output as nonstop
  reading time, the input as typing time, the tokens as copies of War & Peace.
- `awards`: the four highest-scoring awards out of a pool of twenty, plus every earned one.
- `survival_odds`: a 0–99% score from politeness, civility and delegation, with a one-line verdict.
- `prompt_audit`: language mix, the full swear audit, politeness and frustration words.
  Prompts that merely list swear words (and the rest of their thread) are excluded.

Every formula lives in `src/compass.mjs`, `src/eras.mjs`, `src/rhythm.mjs`, `src/economy.mjs` and
`src/awards.mjs` and is deterministic: the same logs
always give the same result.

## How the numbers are made honest

- **Deduplication.** Claude Code writes one transcript line per content block and repeats the
  usage on each; records are deduplicated on `messageId:requestId`. Codex responses are
  deduplicated by `response_id` across session files.
- **Deleted transcripts.** Claude Code removes old transcripts. For days only its
  `stats-cache.json` covers, tokens are estimated: that file sums usage over every line and so
  overcounts, and the correction factor is measured on the days where exact records also exist.
  The payload states the estimated share and a low/high range (`headline.estimated_share_of_total_pct`,
  `headline.total_tokens_range`, `provenance.claude_estimate`).
- **Cost** is the list-price equivalent of your tokens at base-tier API rates, from the pinned
  snapshot in `src/pricing-data.mjs`. It is not an invoice and not what a subscription costs.

## Agent Skill

`skills/llm-wrapped/SKILL.md` teaches a coding agent (Claude Code, Codex, Antigravity, ...) to run
the CLI, read only the aggregate JSON, write a three-line roast and a custom archetype, and inject
them into the presentation with `--inject`. The skill forbids the agent from reading raw logs.

```bash
# Claude Code
mkdir -p ~/.claude/skills && cp -r skills/llm-wrapped ~/.claude/skills/
```

For other agents, copy `skills/llm-wrapped/` into the directory your agent loads skills from.
Then ask: "make my LLM Wrapped and roast me".

## Development

```bash
node --test                                   # unit tests + full CLI runs on a synthetic home
node bin/llm-wrapped.mjs --no-open             # run against your own data
node bin/llm-wrapped.mjs --serve               # ... and look at the cards
node scripts/sync-web.mjs                     # after editing src/: refresh the copies in web/src/
node scripts/build-pricing.mjs <rates.json>   # refresh the price snapshot (LiteLLM format)
```

The viewer must work when only `web/` is deployed, so it cannot import from `src/`. The modules
both sides need (`hash`, `prompts`, `compass`, `eras`, `heatmap`, `roast`, `rhythm`, `economy`,
`awards`, `util`) are copied
into `web/src/` by `scripts/sync-web.mjs`; the test suite fails when a copy is stale.

```
bin/llm-wrapped.mjs      CLI entry point
src/index.mjs           runs the adapters, merges providers, builds the payload
src/fsguard.mjs         the only module that touches user data: allowlist + access audit
src/adapters/           claude, codex, t3, opencode, gemini, grok, pi
src/prompts.mjs         prompt dedupe and the multilingual word audit (counts only)
src/compass.mjs         compass axes, value pills, survival odds
src/eras.mjs            monthly model mix and era chapters
src/pricing.mjs         list-price cost model (+ pricing-data.mjs snapshot)
src/heatmap.mjs         the year as one digit per day
src/rhythm.mjs          weekdays, blocks of the day, the rhythm label
src/economy.mjs         words typed against words written back, real-world units
src/awards.mjs          twenty awards, the four that fit best
src/hash.mjs            #d= share encoding, shared with the browser viewer
src/roast.mjs           roast prompt and validation of injected roasts
src/serve.mjs           the loopback static server behind --serve
scripts/sync-web.mjs    copies the browser-safe modules of src/ into web/src/
skills/llm-wrapped/      installable Agent Skill
web/index.html          the viewer: landing page, story, Share Studio
web/styles.css          page chrome, light and dark
web/src/main.js         routing, toggles, handle, roast paste, downloads
web/src/cards.js        the twelve cards as pure functions of the share data
web/src/story.js        story mode: per-card commentary and the three quizzes (pure functions)
web/src/export-png.js   2x PNG export in the browser, fonts inlined
web/src/web-import.js   ChatGPT / Claude.ai exports, payload JSON, the copy-paste memory prompt and its reply parser
web/src/demo-data.js    invented numbers for the demo
web/src/hash.js, core/  generated copies of the shared modules
web/fonts/              Archivo and Martian Mono (SIL Open Font License), self-hosted
web/_headers            Cloudflare Pages headers: nosniff, no-referrer, immutable fonts
```

## Support

LLM Wrapped is free and stays local. If it made you laugh, you can
[buy me a coffee](https://buymeacoffee.com/afloresep).

## License

MIT
