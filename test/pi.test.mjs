import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildWrapped } from '../src/index.mjs';
import { createGuard, PrivacyError } from '../src/fsguard.mjs';
import { foldProvider, PROVIDER_LABEL } from '../src/util.mjs';

const UNTIL = new Date(2026, 11, 31, 23, 59, 59).getTime();
const CANARY = 'CANARY-PI-PROMPT';
const INJECTED = 'INJECTED-PI-REMINDER';
const SECRET = 'SUPERSECRET-PI-AUTH';
const PROJECT = 'canary-pi-project';

// Model ids with no published list price, so the cost assertions depend only on what the log says.
const MODEL_A = 'acme-flash-a';
const MODEL_B = 'acme-pro-b';

function write(dir, name, value) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
}

const line = (o) => `${JSON.stringify(o)}\n`;

/** One assistant message with usage, plus whatever content parts are given. */
function assistant({ ts, model, input, cacheRead, output, content = [], cost = null }) {
  return line({
    type: 'message',
    id: `m-${ts}`,
    timestamp: ts,
    message: {
      role: 'assistant',
      content,
      provider: 'nan',
      model,
      usage: {
        input,
        output,
        cacheRead,
        cacheWrite: 0,
        reasoning: 0,
        totalTokens: input + output + cacheRead,
        cost: {
          total: cost ?? 0,
          totalFromProvider: typeof cost === 'number',
        },
      },
      stopReason: 'stop',
    },
  });
}

function homeWithPi() {
  const home = join(tmpdir(), `llm-wrapped-pi-${Date.now()}`);
  const sessions = join(home, '.pi', 'agent', 'sessions', `--work-${PROJECT}--`);

  // Session 1: a real prompt, an assistant turn with two tool calls, and a harness injection that
  // must never count as a prompt.
  write(
    sessions,
    '2026-04-02T10-00-00-000Z_01a24011-aaaa.jsonl',
    [
      line({ type: 'session', version: 1, id: 's1', timestamp: '2026-04-02T10:00:00.000Z', cwd: `/work/${PROJECT}` }),
      line({
        type: 'message',
        timestamp: '2026-04-02T10:00:05.000Z',
        message: { role: 'user', content: `${CANARY} fix the thing`, timestamp: 1775812805000 },
      }),
      // Harness injection: written by Pi, never typed by a person.
      line({
        type: 'custom_message',
        customType: 'gentle-pi.verifier-settle-reminder',
        timestamp: '2026-04-02T10:00:20.000Z',
        content: `${INJECTED} launch a verifier`,
      }),
      assistant({
        ts: '2026-04-02T10:00:30.000Z',
        model: MODEL_A,
        input: 1000,
        cacheRead: 400,
        output: 100,
        content: [
          { type: 'thinking', thinking: 'hmm' },
          { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'ls' } },
          { type: 'toolCall', id: 'c2', name: 'subagent_run', arguments: { agent: 'x' } },
        ],
      }),
      // Other year: must not be counted anywhere.
      assistant({ ts: '2025-04-02T10:00:30.000Z', model: MODEL_A, input: 999_999, cacheRead: 0, output: 999 }),
      // A hand-edited log can carry a non-array content: it must be skipped, never thrown on.
      line({
        type: 'message',
        timestamp: '2026-04-02T10:00:40.000Z',
        message: { role: 'assistant', model: MODEL_A, content: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
      }),
      // An unparsable line is skipped the same way.
      'not json at all\n',
    ].join(''),
  );

  // Session 2: a provider that reports its own billed amount, which is ignored (list pricing only).
  write(
    sessions,
    '2026-05-11T08-00-00-000Z_01a24011-bbbb.jsonl',
    [
      line({ type: 'session', version: 1, id: 's2', timestamp: '2026-05-11T08:00:00.000Z' }),
      assistant({ ts: '2026-05-11T08:00:30.000Z', model: MODEL_B, input: 50, cacheRead: 0, output: 10, cost: 0.25 }),
    ].join(''),
  );

  write(join(home, '.pi', 'agent'), 'auth.json', JSON.stringify({ token: SECRET }));
  return home;
}

test('pi: counts per-message usage, counts only real prompts, and keeps text out of the payload', async () => {
  assert.equal(PROVIDER_LABEL.pi, 'Pi');
  assert.equal(foldProvider('pi'), 'pi');
  assert.equal(foldProvider('pi-coding-agent'), 'pi');

  const home = homeWithPi();
  try {
    const guard = createGuard({ home });
    assert.throws(() => guard.readFile(join(home, '.pi', 'agent', 'auth.json'), 'pi'), PrivacyError);

    const { payload, audit, sources } = await buildWrapped({ home, year: 2026, until: UNTIL });
    assert.equal(sources.pi, true);
    assert.equal(audit.blocked, 0);

    const pi = payload.providers_merged.pi;
    assert.equal(pi.label, 'Pi');
    assert.equal(pi.sessions, 2);
    assert.equal(pi.total_tokens, 1560);
    assert.equal(pi.active_days, 2);

    // Tokens are split like every other source: input is non-cached, cache_read is its own bucket.
    const a = pi.models[MODEL_A].tokens;
    assert.equal(a.input, 1000);
    assert.equal(a.cache_read, 400);
    assert.equal(a.output, 100);
    assert.equal(a.total, 1500);

    // The receipt is list value: Pi's own reported bill is ignored, so unpriced models stay at $0.
    assert.equal(pi.models[MODEL_B].cost_usd, 0);
    assert.equal(pi.models[MODEL_A].cost_usd, 0);
    assert.equal(pi.cost_usd, 0);

    // Tool calls and subagents reach the headline counters.
    assert.equal(pi.api_calls_measured, 2);
    assert.equal(payload.headline.tool_calls, 2);
    assert.equal(payload.headline.subagents_spawned, 1);

    // Only the real prompt counts; the custom_message injection does not.
    assert.equal(payload.headline.human_prompts, 1);
    assert.equal(payload.reflexes.actions_per_prompt, 2);

    const dumped = JSON.stringify(payload);
    assert.equal(dumped.includes(CANARY), false);
    assert.equal(dumped.includes(INJECTED), false);
    assert.equal(dumped.includes(SECRET), false);
    assert.equal(dumped.includes(PROJECT), false);
    assert.equal(dumped.includes(home), false);
    assert.equal('top_projects_by_tokens' in payload, false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('pi: a home with no Pi directory does not report the provider', async () => {
  const home = join(tmpdir(), `llm-wrapped-empty-pi-${Date.now()}`);
  mkdirSync(home);
  try {
    const { sources, payload } = await buildWrapped({ home, year: 2026, until: UNTIL });
    assert.equal(sources.pi, false);
    assert.equal(payload.providers_merged.pi, undefined);
    assert.equal(payload.headline.tool_calls, 0);
    assert.equal(payload.headline.subagents_spawned, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
