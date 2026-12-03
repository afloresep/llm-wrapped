import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildWrapped } from '../src/index.mjs';
import { createGuard, PrivacyError } from '../src/fsguard.mjs';
import { prettyModel, foldProvider } from '../src/util.mjs';

const UNTIL = new Date(2026, 11, 31, 23, 59, 59).getTime();
const CANARY = 'CANARY-GROK-PROMPT';
const SECRET = 'SUPERSECRET-GROK-AUTH';
const PROJECT = 'canary-project';

function write(dir, name, value) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
}

function usage(sessionId, session, turns) {
  return { sessionId, updatedAt: '2026-08-01T00:00:00.000Z', session, turns };
}

function homeWithGrok() {
  const home = join(tmpdir(), `llm-wrapped-grok-${Date.now()}`);
  const deltaId = 'delta-session';
  const snapId = 'snap-session';
  const oddId = 'odd-session';
  write(join(home, '.grok', 'agent-host', 'sessions', deltaId), 'usage.json', usage(deltaId, {
    inputTokens: 1_100_999,
    cachedReadTokens: 400_000,
    cacheCreationTokens: 0,
    outputTokens: 60_999,
    modelCalls: 4,
    primaryModelId: 'grok-4.7',
    modelUsage: {
      'grok-4.7': { inputTokens: 1_000_000, cachedReadTokens: 400_000, outputTokens: 50_000, modelCalls: 2 },
      'grok-code-fast-1': { inputTokens: 100_999, cachedReadTokens: 0, outputTokens: 10_999, modelCalls: 2 },
    },
  }, [
    {
      endedAt: '2026-04-02T15:00:00.000Z',
      inputTokens: 1_100_000,
      cachedReadTokens: 400_000,
      outputTokens: 60_000,
      modelCalls: 3,
      primaryModelId: 'grok-4.7',
      modelUsage: {
        'grok-4.7': { inputTokens: 1_000_000, cachedReadTokens: 400_000, outputTokens: 50_000, modelCalls: 2 },
        'grok-code-fast-1': { inputTokens: 100_000, cachedReadTokens: 0, outputTokens: 10_000, modelCalls: 1 },
      },
    },
    {
      endedAt: '2025-06-01T12:00:00.000Z',
      inputTokens: 999,
      cachedReadTokens: 0,
      outputTokens: 999,
      modelCalls: 1,
      primaryModelId: 'grok-4.7',
      modelUsage: { 'grok-4.7': { inputTokens: 999, outputTokens: 999, modelCalls: 1 } },
    },
  ]));
  write(join(home, '.grok', 'agent-host', 'sessions', snapId), 'usage.json', usage(snapId, {
    inputTokens: 25,
    cachedReadTokens: 0,
    outputTokens: 4,
    modelCalls: 2,
    primaryModelId: 'grok-4.7',
    modelUsage: { 'grok-4.7': { inputTokens: 25, outputTokens: 4, modelCalls: 2 } },
  }, [
    { endedAt: '2026-06-01T00:00:00.000Z', inputTokens: 10, outputTokens: 1, modelUsage: { 'grok-4.7': { inputTokens: 10, outputTokens: 1, modelCalls: 1 } } },
    { endedAt: '2026-06-02T00:00:00.000Z', inputTokens: 25, outputTokens: 4, modelUsage: { 'grok-4.7': { inputTokens: 25, outputTokens: 4, modelCalls: 2 } } },
  ]));
  write(join(home, '.grok', 'agent-host', 'sessions', oddId), 'usage.json', usage(oddId, {
    inputTokens: 100,
    outputTokens: 5,
    modelCalls: 4,
    primaryModelId: 'grok-4.7',
    modelUsage: { 'grok-4.7': { inputTokens: 100, outputTokens: 5, modelCalls: 4 } },
  }, [
    { endedAt: '2026-07-01T00:00:00.000Z', inputTokens: 40, outputTokens: 1 },
    { endedAt: '2026-07-02T00:00:00.000Z', inputTokens: 40, outputTokens: 1 },
  ]));
  const encoded = encodeURIComponent(`/work/${PROJECT}`);
  const history = [
    JSON.stringify({ timestamp: '2026-04-02T14:00:00.000Z', prompt: `${CANARY} do the thing`, session_id: deltaId, is_bash: false }),
    JSON.stringify({ timestamp: '2026-04-02T14:05:00.000Z', prompt: 'yes', session_id: deltaId, is_bash: false }),
    JSON.stringify({ timestamp: '2025-01-01T00:00:00.000Z', prompt: 'old prompt', session_id: deltaId, is_bash: false }),
  ].join('\n');
  write(join(home, '.grok', 'sessions', encoded), 'prompt_history.jsonl', `${history}\n`);
  write(join(home, '.grok'), 'auth.json', JSON.stringify({ token: SECRET }));
  return home;
}

test('grok: usage ledger counts once, drops other years, and keeps prompt text out of the payload', async () => {
  assert.equal(prettyModel('grok-4.7'), 'Grok 4.7');
  assert.equal(prettyModel('grok-code-fast-1'), 'Grok Code Fast 1');
  assert.equal(foldProvider('xai-grok-prod'), 'grok');
  assert.equal(foldProvider('cursor-agent'), 'cursor');

  const home = homeWithGrok();
  try {
    const guard = createGuard({ home });
    assert.throws(() => guard.readFile(join(home, '.grok', 'auth.json'), 'grok'), PrivacyError);

    const { payload, audit, sources } = await buildWrapped({ home, year: 2026, until: UNTIL });
    assert.equal(sources.grok, true);
    assert.equal(audit.blocked, 0);
    const grok = payload.providers_merged.grok;
    assert.equal(grok.label, 'Grok');
    assert.equal(grok.sessions, 3);
    assert.equal(grok.total_tokens, 1_160_000 + 29 + 105);
    assert.equal(grok.api_calls_measured, 3 + 2 + 4);
    assert.equal(grok.models['grok-4.7'].display_name, 'Grok 4.7');
    assert.equal(grok.models['grok-4.7'].tokens.input, 600_000 + 25 + 100);
    assert.equal(grok.models['grok-4.7'].tokens.cache_read, 400_000);
    assert.equal(grok.models['grok-4.7'].tokens.output, 50_000 + 4 + 5);
    assert.equal(grok.models['grok-code-fast-1'].tokens.total, 110_000);
    assert.equal(payload.headline.human_prompts, 2);
    assert.equal(payload.reflexes.top_command.phrase, 'yes');

    const dumped = JSON.stringify(payload);
    assert.equal(dumped.includes(CANARY), false);
    assert.equal(dumped.includes(SECRET), false);
    assert.equal(dumped.includes(PROJECT), false);
    assert.equal(dumped.includes(home), false);
    assert.equal('top_projects_by_tokens' in payload, false);

    const named = await buildWrapped({ home, year: 2026, until: UNTIL, includeProjects: true });
    assert.equal(named.payload.top_projects_by_tokens[0].project, PROJECT);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('grok: a home with no Grok directory does not report the provider', async () => {
  const home = join(tmpdir(), `llm-wrapped-empty-${Date.now()}`);
  mkdirSync(home);
  try {
    const { sources, payload } = await buildWrapped({ home, year: 2026, until: UNTIL });
    assert.equal(sources.grok, false);
    assert.equal(payload.providers_merged.grok, undefined);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
