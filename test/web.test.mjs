// Tests for the static viewer in web/: the browser copy of the share codec, the chat-export
// importer, the card renderers, the demo data, the local server and the CLI flags that feed them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { deflateRawSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as cli from '../src/hash.mjs';
import * as web from '../web/src/hash.js';
import { buildWrapped } from '../src/index.mjs';
import { serveViewer } from '../src/serve.mjs';
import { staleCopies, WEB_MODULES } from '../scripts/sync-web.mjs';
import { makeFixtureHome } from '../scripts/fixture-home.mjs';
import { importJson, importFile, detectFormat, parseChatGPT, parseClaude, buildWebPayload, listZip, readZipText, memoryPrompt, parsePromptReply, extractReplyJson } from '../web/src/web-import.js';
import { CARDS, COMPASS_KEYS, COMPASSES, CARD_CSS, MEMORY_NOTE, AWARD_ICON, renderCard, defaultRoast, cardSize, cardName } from '../web/src/cards.js';
import { AWARD_ICONS, AWARD_POOL, computeAwards } from '../web/src/core/awards.js';
import { computeRhythmFromPayload } from '../web/src/core/rhythm.js';
import { computeEconomyAndUnits } from '../web/src/core/economy.js';
import { commentary, quizFor, judgeQuiz, QUIZ_CARDS } from '../web/src/story.js';
import { DEMO_SHARE } from '../web/src/demo-data.js';
import { zipStore } from '../web/src/export-png.js';
import * as matrix from '../web/src/matrix.js';
import { MATRIX_API } from '../web/src/matrix-config.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'bin/llm-wrapped.mjs');
const UNTIL = new Date(2026, 11, 31, 23, 59, 59).getTime();

let home;
let payload;
before(async () => {
  home = makeFixtureHome();
  ({ payload } = await buildWrapped({ home, year: 2026, until: UNTIL }));
});
after(() => rmSync(home, { recursive: true, force: true }));

// ----------------------------------------------------------------------------- hash parity
test('web hash: web/src/hash.js is the generated copy of src/hash.mjs and every core copy is fresh', () => {
  assert.deepEqual(staleCopies(), [], 'run: node scripts/sync-web.mjs');
  for (const [src, out] of WEB_MODULES) {
    assert.deepEqual(readFileSync(join(ROOT, 'web/src', out)), readFileSync(join(ROOT, 'src', src)), out);
  }
  assert.doesNotMatch(readFileSync(join(ROOT, 'web/src/hash.js'), 'utf8'), /from 'node:|\.mjs'/, 'the browser copy has no Node imports');
});

test('web hash: the browser codec round-trips the exact output of the CLI codec, both ways', async () => {
  const packed = cli.packShare(payload, { handle: '@afloresep' });
  assert.deepEqual(web.packShare(payload, { handle: '@afloresep' }), packed, 'same packing');
  const fromCli = await cli.encodeHash(packed);
  const fromWeb = await web.encodeHash(packed);
  assert.equal(fromWeb, fromCli, 'same bytes for the same share');
  assert.deepEqual(await web.decodeHash(`#d=${fromCli}`), packed, 'browser decodes a CLI link');
  assert.deepEqual(await cli.decodeHash(fromWeb), packed, 'CLI decodes a browser link');
  assert.deepEqual(web.unpackShare(await web.decodeHash(fromCli)), cli.unpackShare(packed), 'same view');
  // extra fragment parameters after the data do not disturb decoding of the d= value itself
  assert.deepEqual(await web.decodeHash(new URLSearchParams(`d=${fromCli}&card=6&compass=vibe`).get('d')), packed);
});

test('web hash: the link carries what the cards print (handle, dates, word counts) and stays under 2 KB', async () => {
  const packed = cli.packShare(payload, { handle: 'afloresep' });
  const view = web.unpackShare(packed);
  assert.equal(view.handle, '@afloresep', 'the @ is added');
  assert.equal(view.period.first_activity, payload.meta.first_activity);
  assert.equal(view.period.last_activity, payload.meta.last_activity);
  assert.equal(view.totals.total_tokens_exact, payload.headline.total_tokens);
  assert.equal(view.totals.accounts, payload.headline.accounts);
  const au = payload.prompt_audit;
  assert.equal(view.talk.polite_prompts, au.politeness.prompts_with_please_or_thanks);
  assert.equal(view.talk.impatient_prompts, au.frustration.prompts_with_why_fix_or_still);
  assert.equal(view.talk.prompts_audited, au.prompts_audited);
  assert.equal(view.talk.please_prompts, au.politeness.prompts_with_please);
  assert.ok(view.talk.polite_words.length <= 3 && view.talk.impatient_words.length <= 3);
  for (const w of [...view.talk.polite_words, ...view.talk.impatient_words]) assert.ok(w.count > 0 && typeof w.word === 'string');
  assert.equal(view.web, null);
  assert.ok((await cli.encodeHash(packed)).length + 3 < 2000);

  // handles are validated, never trusted
  assert.equal(cli.cleanHandle('@a_b.c-9'), '@a_b.c-9');
  for (const bad of ['', '@', 'two words', '<script>', '@' + 'x'.repeat(31), null, undefined]) assert.equal(cli.cleanHandle(bad), null, String(bad));
  assert.equal(web.unpackShare({ ...packed, hd: '<img src=x>' }).handle, null);
  assert.equal(web.unpackShare(cli.packShare(payload)).handle, null, 'no handle unless one is passed');

  // links made before these fields existed still open
  const old = structuredClone(packed);
  for (const k of ['xt', 'tk', 'hd', 'wd']) delete old[k];
  old.rf.length = 10;
  old.sw[4] = old.sw[4].map(([lang, count]) => [lang, count]);
  const legacy = web.unpackShare(old);
  assert.equal(legacy.talk, null);
  assert.equal(legacy.period.first_activity, null);
  for (const c of CARDS) assert.doesNotMatch(renderCard(c.id, legacy), /undefined|NaN/, `${c.id} renders an old link`);
  assert.equal(legacy.weekday_counts, null);
  assert.match(renderCard('rhythm', legacy), /When you actually think · by active day/, 'an old link draws active days per weekday and says so');
  assert.deepEqual(view.weekday_counts, Object.values(payload.prompts.weekday_local), 'a new link carries the exact weekday counts');
  assert.doesNotMatch(renderCard('rhythm', view), /by active day/);
});

// ----------------------------------------------------------------------------- chat exports
const at = (month, day, hour = 10, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime();

/** A ChatGPT conversations.json: mapping nodes, epoch-second timestamps, hidden and non-text nodes mixed in. */
function chatgptExport() {
  const node = (id, role, ts, text, extra = {}) => [id, { id, message: { id, author: { role }, create_time: ts / 1000, content: { content_type: 'text', parts: [text] }, metadata: extra }, parent: null, children: [] }];
  const conv = (title, entries) => ({ title, create_time: entries.find(([, n]) => n.message)[1].message.create_time, mapping: Object.fromEntries(entries) });
  return [
    conv('kernel', [
      ['root', { id: 'root', message: null, parent: null, children: [] }],
      node('s1', 'system', at(3, 2, 9), 'You are ChatGPT', { is_visually_hidden_from_conversation: true }),
      node('u1', 'user', at(3, 2, 9, 1), 'please explain how the linux kernel scheduler works'),
      node('a1', 'assistant', at(3, 2, 9, 2), 'The scheduler picks the next task to run on each CPU.', { model_slug: 'gpt-4o' }),
      node('u2', 'user', at(3, 2, 9, 5), 'why is it still wrong? fix it'),
      node('a2', 'assistant', at(3, 2, 9, 6), 'Here is the corrected explanation with more detail about run queues.', { model_slug: 'gpt-4o' }),
      ['t1', { id: 't1', message: { id: 't1', author: { role: 'tool' }, create_time: at(3, 2, 9, 7) / 1000, content: { content_type: 'execution_output', text: 'damn fuck' } } }],
      ['c1', { id: 'c1', message: { id: 'c1', author: { role: 'assistant' }, create_time: at(3, 2, 9, 7) / 1000, content: { content_type: 'code', text: 'print(1)' }, metadata: { model_slug: 'gpt-4o' } } }],
    ]),
    conv('late night', [
      node('u3', 'user', at(3, 3, 3), 'this is fucking useless'),
      node('a3', 'assistant', at(3, 3, 3, 1), 'Sorry about that. Let us try again.', { model_slug: 'o3' }),
      node('u4', 'user', at(3, 4, 11), 'thanks'),
      node('a4', 'assistant', at(3, 4, 11, 1), 'You are welcome.', { model_slug: 'o3' }),
      node('u5', 'user', at(7, 9, 15), 'continue'),
      node('a5', 'assistant', at(7, 9, 15, 1), 'Continuing from where we stopped.', { model_slug: 'gpt-5' }),
      ['img', { id: 'img', message: { id: 'img', author: { role: 'user' }, create_time: at(7, 9, 16) / 1000, content: { content_type: 'multimodal_text', parts: [{ asset_pointer: 'file-service://x' }, 'what is in this picture?'] } } }],
    ]),
    conv('last year', [node('old', 'user', new Date(2025, 5, 1, 12).getTime(), 'an old prompt from 2025 that must not count')]),
  ];
}

/** A Claude.ai conversations.json: chat_messages with ISO timestamps, text or content blocks. */
function claudeExport() {
  const msg = (sender, ts, text, blocks = false) => ({ uuid: `${sender}-${ts}`, sender, created_at: new Date(ts).toISOString(), ...(blocks ? { text: '', content: [{ type: 'text', text }, { type: 'tool_use', name: 'x' }] } : { text }) });
  return [
    { uuid: 'c1', name: 'thesis', created_at: new Date(at(5, 10)).toISOString(), chat_messages: [
      msg('human', at(5, 10, 14), 'por favor, ayúdame con esto que quiero hacer, gracias'),
      msg('assistant', at(5, 10, 14, 1), 'Claro, vamos paso a paso con tu documento.'),
      msg('human', at(5, 11, 14), 'thank you, please continue with the protein folding simulation', true),
      msg('assistant', at(5, 11, 14, 1), 'Here is the next part of the simulation setup.', true),
      msg('human', at(5, 12, 14), 'yes'),
      msg('assistant', at(5, 12, 14, 1), 'Done.'),
    ] },
    { uuid: 'c2', name: 'empty', created_at: new Date(at(5, 13)).toISOString(), chat_messages: [] },
  ];
}

test('web import: a ChatGPT conversations.json becomes a message-based wrapped', () => {
  const data = chatgptExport();
  assert.equal(detectFormat(data), 'chatgpt');
  const parsed = parseChatGPT(data);
  assert.equal(parsed.source, 'ChatGPT');
  assert.equal(parsed.conversations.length, 3);
  assert.deepEqual(parsed.conversations[0].messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant'], 'system, tool and code nodes are skipped');

  const { kind, share, view } = importJson(data);
  assert.equal(kind, 'chatgpt');
  assert.equal(view.year, 2026, 'the year of the latest message');
  assert.deepEqual(view.web, { source: 'ChatGPT', conversations: 2, user_messages: 6, assistant_messages: 5, messages: 11, words_typed: 26, words_received: 37, topics: [] }, 'counts cover 2026 only');
  assert.equal(view.is_memory_estimate, false, 'a parsed export is a count, not an estimate');
  assert.equal(view.totals.total_tokens, 0);
  assert.equal(view.totals.human_prompts, 6);
  assert.equal(view.totals.active_days, 4);
  assert.equal(view.totals.models_used, 3);
  assert.deepEqual(view.providers.map((p) => p.label), ['ChatGPT']);
  assert.deepEqual(view.models.map((m) => m.display_name), ['GPT-4o', 'o3', 'GPT-5']);
  // monthly volume is messages; the model mix comes from the replies
  assert.deepEqual(view.eras.months.map((m) => m.messages), [0, 0, 8, 0, 0, 0, 3, 0, 0, 0, 0, 0]);
  assert.ok(view.eras.months.every((m) => m.total_tokens === 0));
  // the same word lists as the CLI
  assert.equal(view.talk.polite_prompts, 2, 'please + thanks');
  assert.equal(view.talk.impatient_prompts, 1, 'why / fix / still in one prompt');
  assert.equal(view.swear_jar.total_occurrences, 2, 'fuck + useless; the tool output is never read');
  assert.equal(view.reflexes.top_command.phrase, 'continue');
  assert.equal(view.peak_chaos.busiest_token_day, null);
  assert.equal(view.peak_chaos.busiest_prompt_day.date, '2026-03-02');
  assert.equal(view.peak_chaos.hourly_prompts_local[3], 1, 'the 3 AM prompt');
  assert.equal(view.heatmap.basis, 'prompts');
  assert.equal(view.heatmap.levels.length, 365);
  assert.equal(view.period.first_activity, '2026-03-02');
  for (const key of COMPASS_KEYS) assert.ok(Object.values(COMPASSES[key].quadrants).includes(view.compass[key].archetype), key);
  // nothing typed survives: the share holds counts and fixed-list words only
  const json = JSON.stringify(share);
  for (const leak of ['scheduler', 'kernel', 'picture', 'run queues', '2025']) assert.ok(!json.includes(leak), `"${leak}" must not reach the share`);
  assert.equal(importJson(data, { year: 2025 }).view.totals.human_prompts, 1, 'another year can be asked for');
});

test('web import: a Claude.ai conversations.json is parsed, including content blocks and Spanish', () => {
  const data = claudeExport();
  assert.equal(detectFormat(data), 'claude');
  const parsed = parseClaude(data);
  assert.equal(parsed.conversations.length, 1, 'empty conversations are dropped');
  assert.equal(parsed.conversations[0].messages[2].text, 'thank you, please continue with the protein folding simulation');

  const { view } = importJson(data);
  assert.equal(view.web.source, 'Claude');
  assert.equal(view.web.user_messages, 3);
  assert.equal(view.web.assistant_messages, 3);
  assert.equal(view.totals.models_used, 0, 'the export names no models');
  assert.deepEqual(view.eras.series, ['Other']);
  assert.equal(view.eras.months[4].messages, 6);
  assert.equal(view.talk.polite_prompts, 2);
  assert.ok(view.talk.polite_words.some((w) => w.word === 'gracias' || w.word === 'por favor'));
  assert.equal(view.talk.spanish_prompts, 1);
  assert.equal(view.totals.longest_streak_days, 3);
  assert.equal(view.reflexes.top_command.phrase, 'yes');
  assert.equal(view.swear_jar.total_occurrences, 0);
  assert.equal(detectFormat({ conversations: data }), 'claude', 'a wrapped list is accepted too');
});

test('web import: llm-wrapped payloads and share objects load as they are; anything else is refused', () => {
  const fromPayload = importJson(payload, { handle: '@me' });
  assert.equal(fromPayload.kind, 'payload');
  assert.deepEqual(fromPayload.share, cli.packShare(payload, { handle: '@me' }));
  const fromShare = importJson(cli.packShare(payload));
  assert.equal(fromShare.kind, 'share');
  assert.deepEqual(fromShare.view, cli.unpackShare(cli.packShare(payload)));
  for (const bad of [null, 42, 'x', [], [{ hello: 1 }], { foo: 'bar' }, { v: 2, t: [] }]) {
    assert.equal(detectFormat(bad), null);
    assert.throws(() => importJson(bad), /not a ChatGPT or Claude export/);
  }
  assert.throws(() => buildWebPayload({ source: 'ChatGPT', conversations: [] }), /no messages/);
});

/** A zip with deflated and stored entries, written by hand so the reader is tested against the format, not a library. */
function makeZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data, stored, declaredSize } of files) {
    const nameBuf = Buffer.from(name);
    const raw = Buffer.from(data);
    const body = stored ? raw : deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(4, 28); // a 4-byte extra field the reader has to skip
    parts.push(local, nameBuf, Buffer.from([0x99, 0x99, 0, 0]), body);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(stored ? 0 : 8, 10);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(declaredSize ?? raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + 4 + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22 + 7);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(7, 20);
  end.write('comment', 22);
  return new Blob([Buffer.concat([...parts, cdBuf, end])]);
}

test('web import: the export .zip is read in place (central directory + inflate), no library', async () => {
  const chat = JSON.stringify(chatgptExport());
  const zip = makeZip([
    { name: 'user.json', data: '{"email":"never-read@example.test"}' },
    { name: 'chat.html', data: '<html>'.repeat(2000) },
    { name: 'conversations.json', data: chat },
  ]);
  const entries = await listZip(zip);
  assert.deepEqual(entries.map((e) => e.name), ['user.json', 'chat.html', 'conversations.json']);
  assert.equal(entries[2].method, 8);
  assert.ok(entries[2].compressedSize < chat.length);
  assert.equal(await readZipText(zip, entries[2]), chat);
  const viaZip = await importFile(zip);
  assert.equal(viaZip.kind, 'chatgpt');
  assert.deepEqual(viaZip.view, importJson(chatgptExport()).view, 'same result as the bare JSON');

  // stored (uncompressed) entries, a nested folder and split conversation files
  const [a, b] = [claudeExport(), chatgptExport()];
  const nested = makeZip([
    { name: 'export/conversations-001.json', data: JSON.stringify(a), stored: true },
    { name: 'export/conversations-000.json', data: JSON.stringify([]) },
    { name: 'export/deeper/conversations.json', data: JSON.stringify(b) },
  ]);
  assert.equal((await importFile(nested)).view.web.source, 'Claude', 'files of the shallowest folder are merged; deeper ones are ignored');

  // plain JSON files and useful errors
  assert.equal((await importFile(new Blob([JSON.stringify(claudeExport())]))).kind, 'claude');
  await assert.rejects(importFile(new Blob(['not json at all'])), /not valid JSON/);
  await assert.rejects(importFile(makeZip([{ name: 'readme.txt', data: 'hi' }])), /No conversations\.json inside this zip/);

  // the studio's "download all" zip is a real zip: the same reader opens it
  const out = zipStore([{ name: '01-a.png', bytes: new Uint8Array([1, 2, 3, 4]) }, { name: 'ñ.txt', bytes: new TextEncoder().encode('hola') }]);
  const outEntries = await listZip(out);
  assert.deepEqual(outEntries.map((e) => [e.name, e.method, e.size]), [['01-a.png', 0, 4], ['ñ.txt', 0, 4]]);
  assert.equal(await readZipText(out, outEntries[1]), 'hola');
});

// ----------------------------------------------------------------------------- cards
const BANNED = [
  [/—/, 'em dash'],
  // the only place the word may appear is the price unit on the real-world-units card
  [/spotify(?! Premium at list API value)/i, 'Spotify'],
  [/>\s*0[1-9]\s*</, '01 / 02 / 03 marker'],
  [/undefined|NaN|\[object/, 'broken value'],
  [/\bThe [A-Z][\w-]+ [A-Z][\w-]+/, '"The Adjective Noun" archetype'],
  [/eyebrow|kicker/i, 'eyebrow'],
];
const text = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
function renderAll(view, label) {
  const out = {};
  for (const theme of ['light', 'dark']) {
    for (const c of CARDS) {
      for (const compass of c.compass ? COMPASS_KEYS : ['command']) {
        const html = renderCard(c.id, view, { theme, compass });
        for (const [re, what] of BANNED) assert.doesNotMatch(html, re, `${label} · ${c.id} · ${theme}: ${what}`);
        if (c.id !== 'units') assert.doesNotMatch(html, /spotify/i, `${label} · ${c.id}: Spotify`);
        assert.doesNotMatch(html, /<h2>[^<]*<\/h2>\s*<p class="sub">\s*<\/p>|\p{Extended_Pictographic}/u, `${label} · ${c.id}: no emoji, no empty subtitle`);
        assert.match(html, new RegExp(`^<article class="aw-card ${theme} c-`), `${label} · ${c.id}: themed root`);
        out[`${c.id}:${compass}:${theme}`] = html;
      }
    }
  }
  return out;
}

test('cards: all twelve render from the fixture in both themes and all three compasses', () => {
  const view = web.unpackShare(cli.packShare(payload, { handle: '@afloresep' }));
  const cards = renderAll(view, 'fixture');
  assert.equal(Object.keys(cards).length, 2 * (10 + 2 * 3));
  assert.equal(CARDS.length, 12);
  assert.deepEqual(CARDS.map((c) => c.id), ['receipt', 'eras', 'reflexes', 'talk', 'peak', 'rhythm', 'economy', 'units', 'compass', 'awards', 'odds', 'summary'], 'the story order');
  assert.deepEqual(CARDS.map((c) => c.file), ['01-compute-receipt', '02-model-eras', '03-reflexes', '04-talked-to-machines', '05-peak-day-heatmap', '06-weekly-clock', '07-who-talked-more', '08-real-world-units', '09-compass', '10-awards', '11-survival-roast', '12-summary']);
  assert.deepEqual(cardSize('summary'), { w: 540, h: 675 }, 'the summary is a 4:5 poster');
  assert.deepEqual(cardSize('receipt'), { w: 348, h: 590 });

  const h = payload.headline;
  const receipt = text(cards['receipt:command:light']);
  assert.match(receipt, /Compute receipt/);
  assert.match(receipt, new RegExp(`Certified ${payload.compass.command.archetype}`));
  assert.match(receipt, /@afloresep · npx llm-wrapped/);
  assert.ok(receipt.includes(Math.round(h.tool_calls).toLocaleString('en-US')), 'tool calls');
  assert.equal(cards['receipt:command:light'].replace('aw-card light', 'aw-card dark'), cards['receipt:command:dark'], 'the receipt is the same paper in both themes');

  const eras = cards['eras:command:light'];
  assert.match(text(eras), new RegExp(`${payload.meta.year} model eras`));
  for (const m of ['Jan', 'Dec']) assert.ok(eras.includes(`>${m}</text>`));
  assert.match(text(eras), /Peak month: [A-Z][a-z]{2} · /);

  const reflex = text(cards['reflexes:command:light']);
  assert.match(reflex, /Your reflexes How you prompt/);
  // the hero: the phrase, then "<count> times" + "as your entire prompt" on one line. The count is printed once, with no × sign.
  const top = payload.reflexes.top_command;
  const times = `${top.count.toLocaleString('en-US')} ${top.count === 1 ? 'time' : 'times'}`;
  assert.ok(reflex.includes(`“${top.phrase}” ${times} as your entire prompt`), reflex);
  assert.ok(cards['reflexes:command:light'].includes(`<p class="times"><b>${times}</b><span>as your entire prompt</span></p>`));
  assert.doesNotMatch(reflex, /×|your whole prompt/);
  const runners = payload.reflexes.top_commands.slice(1, 5);
  if (runners.length) assert.ok(reflex.includes(runners.map((c) => `${c.phrase} ${c.count.toLocaleString('en-US')}`).join(' · ')), 'runners-up: phrase and count, no × sign');
  assert.match(reflex, /tool calls per prompt · [\d,]+ total/);
  assert.match(reflex, /retries · still, wrong, again/);
  assert.match(reflex, /rollbacks · undo, revert, broke/);

  const talk = text(cards['talk:command:light']);
  assert.match(talk, /How you talked to machines/);
  assert.match(talk, /polite prompts/);
  assert.match(talk, /ALL-CAPS yells?/);
  assert.match(talk, /Swear jar/);

  const peak = cards['peak:command:light'];
  assert.match(peak, /class="heat"/);
  assert.match(text(peak), /active days/);
  assert.match(peak, /class="peak"/, 'the peak day is lit');

  for (const key of COMPASS_KEYS) {
    const c = cards[`compass:${key}:light`];
    assert.ok(text(c).startsWith(payload.compass[key].archetype), `${key}: the archetype is the title`);
    assert.ok(c.includes(`LLM Wrapped · ${COMPASSES[key].sub.replace('&', '&amp;')}`));
    const pt = payload.compass[key].point;
    const sign = (n) => `${n < 0 ? '−' : '+'}${Math.abs(n).toFixed(1)}`;
    assert.ok(c.includes(`${sign(pt.x)}, ${sign(pt.y)}`), `${key}: the real coordinates are printed`);
    assert.ok(cards[`summary:${key}:dark`].includes(payload.compass[key].archetype), `${key}: the summary follows the compass`);
  }
  assert.deepEqual(COMPASSES.command.quadrants, payload.compass.command.quadrants, 'viewer and CLI agree on the names');
  assert.deepEqual(COMPASSES.vibe.labels, payload.compass.vibe.labels);
  assert.deepEqual(COMPASSES.stack.quadrants, payload.compass.stack.quadrants);

  const odds = text(cards['odds:command:light']);
  assert.match(odds, new RegExp(`AI uprising survival odds ${payload.survival_odds.odds_pct}%`));
  assert.match(odds, /Agent roast Computed from your numbers · no model involved/);
  assert.match(odds, /prompts audited 0 quotes exported 100% local/);
  assert.ok(odds.includes(defaultRoast(view)));

  // an injected or pasted roast replaces the default one, escaped
  const roasted = text(renderCard('odds', view, { roast: { archetype: 'Token <b>Furnace</b>', roast: ['One.', 'Two & three.', 'Four.'] } }));
  assert.match(roasted, /Written locally by your own agent · GitHub Skill/);
  assert.ok(roasted.includes('Token &lt;b&gt;Furnace&lt;/b&gt;. “One. Two & three. Four.”'));

  // the handle is optional and comes from the link or the option, escaped either way
  const anon = web.unpackShare(cli.packShare(payload));
  assert.match(text(renderCard('eras', anon)), /npx llm-wrapped by @afloresep$/);
  assert.match(text(renderCard('receipt', anon)), /\d npx llm-wrapped$/);
  assert.match(text(renderCard('eras', anon, { handle: '@other' })), /@other$/);
  assert.throws(() => renderCard('nope', view), /unknown card/);
  assert.match(CARD_CSS, /\.aw-card\.dark\{/);
  assert.doesNotMatch(CARD_CSS, /url\(|@import|D9FF40/i, 'the card stylesheet loads nothing and has no neon');
});

test('cards 6, 7, 8 and 10: weekly clock, who talked more, real-world units, awards, drawn from the link', () => {
  const view = web.unpackShare(cli.packShare(payload, { handle: '@afloresep' }));
  const rh = computeRhythmFromPayload(view);
  const { word_economy: we, real_world_units: ru } = computeEconomyAndUnits(view);
  const aw = computeAwards(view);

  // weekly clock: seven bars, the busiest one in the accent colour with its share on top, a baseline, four blocks of the day
  const rhythm = renderCard('rhythm', view);
  assert.match(text(rhythm), /^Your weekly clock When you actually think /);
  const chart = /<svg class="week"[\s\S]*?<\/svg>/.exec(rhythm)[0];
  assert.equal(chart.match(/<rect /g).length, rh.weekdays.filter((d) => d.count > 0).length, 'one bar per weekday with prompts');
  assert.equal(chart.match(/<rect [^>]*fill="var\(--accent\)"/g).length, 1, 'only the busiest day is lit');
  assert.ok(chart.includes(`>${rh.busiest_weekday.share_pct}%</text>`), 'the share is printed on the peak bar');
  for (const d of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) assert.ok(chart.includes(`>${d}</text>`), d);
  assert.match(chart, /<path d="M0,[\d.]+H304" stroke="var\(--ink\)"/, 'a baseline');
  const bands = Object.values(rh.time_bands);
  assert.ok(text(rhythm).includes(bands.map((b, i) => `${b.pct}% ${b.label} ${['06–12', '12–18', '18–24', '00–06'][i]}`).join(' ')), text(rhythm));
  assert.equal(Math.round(bands.reduce((a, b) => a + b.pct, 0)), 100);
  assert.ok(text(rhythm).includes(`${rh.rhythm_label} ${rh.weekend_pct}% on weekends · Peak ${String(rh.peak_hour).padStart(2, '0')}:00`), text(rhythm));

  // who talked more: the ratio, both sides in words and novels, the longest prompt, the verdict
  const economy = text(renderCard('economy', view));
  const [, back] = we.ratio_label.split(' : ');
  assert.ok(economy.startsWith(`Who talked more? Input vs. output words ${we.ratio_label} for every word you typed, AI wrote ${back} back You ~`), economy);
  assert.match(renderCard('economy', view), /<p class="mega"><span class="fit" data-fit="300">1 : <em>[\d,.]+<\/em><\/span><\/p>/);
  assert.match(economy, / words AI [\d.,KM]+ words /);
  assert.ok(economy.includes(`Longest single prompt ${we.longest_prompt_chars.toLocaleString('en-US')} chars`), economy);
  assert.ok(economy.endsWith(`${we.verdict} npx llm-wrapped @afloresep`), economy);

  // real-world units: the list price as Spotify Premium, then reading, typing, War & Peace (on a year heavy enough to price)
  const demo = web.unpackShare(DEMO_SHARE);
  assert.match(text(renderCard('economy', demo)), / words · [\d.,]+ novels? AI [\d.,KM]+ words · [\d.,]+ novels? /);
  const du = computeEconomyAndUnits(demo).real_world_units;
  const units = text(renderCard('units', demo));
  assert.ok(units.startsWith(`In real-world units Putting the year to scale ${Math.round(du.spotify_premium_months / 12)} years of Spotify Premium at list API value ${du.spotify_premium_months.toLocaleString('en-US')} months at $11.99 a month `), units);
  assert.match(renderCard('units', demo), /<p class="mega"><span class="fit" data-fit="300">\d+ <small>years<\/small><\/span><\/p>/);
  assert.ok(units.includes(`${du.reading_days_nonstop} days reading AI output nonstop at 250 wpm ~${du.typing_hours} hours pure typing at 60 wpm ${du.war_and_peace_full.toLocaleString('en-US')}× War & Peace, full context · ${du.war_and_peace_output}× output alone`), units);
  // the fixture is a very light year: nothing rounds to "0 hours", and what is too small to say is left out
  const light = text(renderCard('units', view));
  assert.equal(ru.spotify_premium_months < 1, true, 'the fixture costs less than a month of anything');
  assert.match(light, /^In real-world units Putting the year to scale \d+ (?:minutes?|hours?) of nonstop reading at 250 wpm to get through what AI wrote back /);
  assert.doesNotMatch(light, /\b0 (?:hours|minutes|novels|days)|~0 |Spotify/, light);
  assert.doesNotMatch(text(renderCard('economy', view)), /\b0 novels/);

  // awards: the earned count in the subtitle, four rows, each an icon, a title and one line
  const awards = renderCard('awards', view);
  assert.ok(text(awards).startsWith(`Your 2026 awards ${aw.earned_count} of 20 unlocked`), text(awards));
  assert.equal(awards.match(/<li/g).length, 4);
  assert.equal(awards.match(/<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1\.6"/g).length, 4, 'one consistent stroke');
  for (const a of aw.awards) assert.ok(text(awards).includes(`${a.title} ${a.earned ? '' : 'Not yet · '}${a.detail}`), a.title);
  assert.doesNotMatch(awards, /class="[^"]*\b(?:box|tile|panel|chip)\b/, 'a list separated by hairlines, no boxes inside the card');

  // every icon key an award can carry has a glyph, drawn as strokes only
  assert.deepEqual(Object.keys(AWARD_ICON).sort(), [...AWARD_ICONS].sort());
  assert.equal(AWARD_ICONS.length, 20);
  for (const [key, glyph] of Object.entries(AWARD_ICON)) {
    assert.match(glyph, /^(?:<(?:path|circle|rect) [^>]*\/>)+$/, key);
    assert.doesNotMatch(glyph, /fill=|stroke=|style=|<text|\d\.\d{2,}/, `${key}: inherits the one stroke`);
  }
  assert.equal(AWARD_POOL.find((a) => a.id === 'few_words').title, 'Short & Blunt');
  assert.equal(new Set(Object.values(AWARD_ICON)).size, 20, 'twenty different glyphs');
});

test('cards 6, 7, 8 and 10: chat exports and memory estimates fall back to what they really know', () => {
  // a chat export has exact words but no tokens and no price: reading time leads the units card
  const chat = importJson(chatgptExport()).view;
  const cw = computeEconomyAndUnits(chat).word_economy;
  assert.equal(cw.human_words_exact && cw.ai_words_exact, true);
  const chatEconomy = text(renderCard('economy', chat));
  assert.ok(chatEconomy.includes(`${cw.ratio_label} for every word you typed, AI wrote`), chatEconomy);
  assert.doesNotMatch(chatEconomy, /~/, 'counted words carry no tilde');
  const chatUnits = text(renderCard('units', chat));
  assert.match(chatUnits, /^In real-world units Putting the year to scale 6 messages on record /);
  assert.doesNotMatch(chatUnits, /Spotify|War & Peace|\$/);
  const longChat = structuredClone(chat);
  longChat.web = { ...chat.web, words_received: 45_000, words_typed: 3_000 };
  const longChatUnits = text(renderCard('units', longChat));
  assert.match(longChatUnits, /^In real-world units Putting the year to scale [\d.]+ (?:hours?|days) of nonstop reading at 250 wpm to get through what ChatGPT wrote back /);
  assert.doesNotMatch(longChatUnits, /Spotify|War & Peace|\$/);
  assert.match(text(renderCard('rhythm', chat)), /^Your weekly clock When you actually think .*% on weekends/);
  assert.equal(renderCard('awards', chat).match(/<li/g).length, 4);

  // an estimate from chat memory: no weekdays, no word counts, no invented ratio
  const memory = parsePromptReply(fenced(REPLY), { now: NOW }).view;
  const clockCard = text(renderCard('rhythm', memory));
  assert.match(clockCard, /^Your daily clock When you show up · estimated by ChatGPT 23:00 your peak hour, give or take · 11 PM 34% Night 22–06 66% Daytime 06–22 Weekdays not recorded A memory keeps the hour, not the calendar /);
  assert.doesNotMatch(renderCard('rhythm', memory), /class="week"/, 'no weekday chart is drawn from nothing');
  const memEconomy = text(renderCard('economy', memory));
  assert.match(memEconomy, /^Who talked more\? Words were not counted · estimated by ChatGPT ~4,200 messages from you, as ChatGPT remembers it You ~100K words · 1\.2 novels AI not counted Typical prompt 85 chars Messages per active day ~20 No transcript, no word count\. /);
  assert.doesNotMatch(memEconomy, /1 : \d/, 'two assumed lengths do not make a ratio');
  const memUnits = text(renderCard('units', memory));
  assert.match(memUnits, /^In real-world units Putting the year to scale ~4,200 messages, by ChatGPT's estimate about 20 per active day ~27\.8 hours pure typing at 60 wpm /);
  assert.doesNotMatch(memUnits, /Spotify|reading|War & Peace/);
  const memAwards = computeAwards(memory);
  assert.ok(text(renderCard('awards', memory)).startsWith(`Your 2026 awards ${memAwards.earned_count} of 20 unlocked`));

  // the least a reply can hold: forty messages and nothing else
  const bare = parsePromptReply('{"estimated_messages": 40}', { now: NOW }).view;
  assert.match(text(renderCard('rhythm', bare)), /^Your daily clock When you show up · estimated by AI chat ~\d+ active days? out of \d+ No clock on record The reply had no peak hour and no night share /);
  assert.doesNotMatch(renderCard('rhythm', bare), /class="tod"/);
  assert.match(text(renderCard('economy', bare)), /You not counted AI not counted /);
  for (const v of [chat, memory, bare]) for (const id of ['rhythm', 'economy', 'units', 'awards']) for (const theme of ['light', 'dark']) assert.doesNotMatch(renderCard(id, v, { theme }), /undefined|NaN|null|Infinity/, id);

  // the page names each slide for what it shows: an estimate has no receipt and no eras
  assert.deepEqual(CARDS.map((c) => cardName(c.id)), CARDS.map((c) => c.name));
  const fixture = web.unpackShare(cli.packShare(payload));
  assert.deepEqual(CARDS.map((c) => cardName(c.id, fixture)), CARDS.map((c) => c.name));
  assert.deepEqual(['receipt', 'eras', 'peak', 'rhythm', 'awards'].map((id) => cardName(id, memory)), ['Activity summary', 'Model mix', 'Active days and peak hour', 'Your daily clock', 'Your awards']);
  assert.equal(cardName('eras', bare), 'Chat volume');
  assert.equal(cardName('receipt', chat), 'Message receipt');
});

test('cards: heavy swearers, polite users, 3 AM owls, one provider and chat exports each get their variant', () => {
  const base = cli.packShare(payload, { handle: '@x' });
  const variant = (edit) => { const s = structuredClone(base); edit(s); return web.unpackShare(s); };

  // heavy swearer: the profanity is the spotlight, only languages with hits are listed
  const heavy = variant((s) => {
    s.sw = [412, 380, 6, ['useless', 'en', 190], [['en', 380, [['useless', 190], ['fuck', 184], ['shit', 6]]], ['es', 32, [['joder', 32]]]], ['fuck', 'en', 184]];
    s.x[6] = 6.4;
  });
  const heavyTalk = text(renderCard('talk', heavy));
  assert.match(heavyTalk, /Swear jar 1 every 6 prompts “fuck” × 184 412 swears all year/);
  assert.match(heavyTalk, /EN .*380 ES joder ×32 32/);
  assert.doesNotMatch(heavyTalk, /FR|DE|PT|IT|None/);
  assert.match(defaultRoast(heavy), /with a swear every 6 prompts\.$/);
  // a high rate on a handful of prompts is not a habit: no spotlight
  assert.doesNotMatch(text(renderCard('talk', variant((s) => { s.sw[0] = 2; s.x[6] = 9.5; }))), /all year/);
  // a strong word under 10 uses does not take the spotlight from the top word
  const mild = variant((s) => { s.sw[0] = 60; s.sw[5] = ['fuck', 'en', 4]; s.sw[3] = ['useless', 'en', 40]; });
  assert.match(text(renderCard('talk', mild)), /“useless” × 40/);
  renderAll(heavy, 'heavy swearer');

  // clean mouth
  const clean = variant((s) => { s.sw = [0, 0, null, null, [], null]; s.x[6] = 0; });
  assert.match(text(renderCard('talk', clean)), /EN ES FR DE PT IT Six languages checked, none found 0/);
  assert.match(text(renderCard('compass', clean)), /Swears None/);
  assert.match(defaultRoast(clean), /never once swore/);
  renderAll(clean, 'no swears');

  // polite user: emphasis and ratio flip
  const polite = variant((s) => { s.tk[0] = 300; s.tk[1] = 100; s.tk[2] = [['thanks', 200], ['please', 150]]; s.tk[6] = 150; });
  const politeTalk = renderCard('talk', polite);
  assert.match(politeTalk, /<div class="side hot"><p class="big"><span[^>]*>300<\/span><\/p><p class="lab">polite prompts/);
  assert.match(text(politeTalk), /3:1 polite to impatient/);
  assert.match(text(renderCard('summary', polite)), /3:1 polite : impatient/);
  assert.match(text(renderCard('compass', polite)), /Command Polite 3:1/);
  assert.match(defaultRoast(polite), /You thank a language model more often than you correct it/);
  const rude = variant((s) => { s.tk[0] = 0; s.tk[1] = 77; s.tk[2] = []; });
  assert.match(text(renderCard('talk', rude)), /77:0 impatient to polite/);
  renderAll(polite, 'polite');

  // night owl: 20% or more of the prompts between midnight and 5 AM
  const owl = variant((s) => { s.k.n = [48, 23.4]; s.k.h = s.k.h.map((_, i) => (i < 5 ? 300 : 20)); });
  const owlPeak = text(renderCard('peak', owl));
  assert.match(owlPeak, /^Nothing good happens at 3 AM 23%/);
  assert.match(owlPeak, /of your prompts, midnight to 5 AM/);
  assert.match(text(renderCard('peak', variant((s) => { s.k.n = [30, 19.9]; }))), /^What happened on [A-Z][a-z]{2} \d+\?/);
  renderAll(owl, 'night owl');

  // one provider, one model, no chapters to speak of
  const solo = variant((s) => {
    s.p = [s.p[0]];
    s.p[0][1] = 100;
    s.t[2] = 1;
    s.t[3] = 1;
    s.xt[2] = 1;
    s.m = [s.m[0]];
    s.e.n = [s.e.n[0]];
    s.e.r = s.e.r.map(([t]) => [t, 1000, 0]);
    s.e.c = [[1, 12, `${s.e.n[0]} Era`, 100, 100]];
  });
  const soloCards = renderAll(solo, 'single provider');
  assert.match(text(soloCards['receipt:command:light']), /1 provider · 1 model/);
  assert.match(text(soloCards['eras:command:light']), /1 model across 1 provider\./);
  assert.doesNotMatch(soloCards['eras:command:light'], /class="legend"/, 'one model needs no legend');
  assert.doesNotMatch(text(soloCards['eras:command:light']), /Other/);

  // five and six providers: the receipt folds the tail into one line
  const many = variant((s) => { s.p = ['A', 'B', 'C', 'D', 'E', 'F'].map((l, i) => [l, 20 - i, 100 + i, 1000 - i * 100, 'Model']); s.t[2] = 6; });
  const manyReceipt = text(renderCard('receipt', many));
  assert.match(manyReceipt, /D 700M \$103 Other 1\.10B \$209 Total tokens/);
  renderAll(many, 'six providers');

  // the reflex hero on known numbers: one line under the phrase, runners-up without × signs, singular handled
  const reflexHtml = renderCard('reflexes', web.unpackShare(DEMO_SHARE));
  assert.match(text(reflexHtml), /^Your reflexes How you prompt “continue” 212 times as your entire prompt yes 97 · fix it 41 · go on 26 · commit 19 /);
  assert.equal(reflexHtml.match(/212/g).length, 1, 'the count is not repeated');
  assert.match(reflexHtml, /<p class="mega"><span class="fit" data-fit="300">“continue”<\/span><\/p>\n<p class="times"><b>212 times<\/b><span>as your entire prompt<\/span><\/p>\n<p class="runners">yes <b>97<\/b> · /);
  assert.match(CARD_CSS, /\.aw-card \.times b\{font-size:21px;[^}]*color:var\(--accent\)/, 'bold terracotta, proportional');
  assert.match(CARD_CSS, /\.aw-card \.times span\{font-size:14px;[^}]*color:var\(--muted\)/);
  assert.match(text(renderCard('reflexes', variant((s) => { s.rf[0] = [['ok', 1]]; }))), /“ok” 1 time as your entire prompt \d/);

  // no favourite command: the median prompt leads
  const quiet = variant((s) => { s.rf[0] = []; });
  assert.match(text(renderCard('reflexes', quiet)), /^Your reflexes How you prompt \d[\d,]* chars in your median prompt/);

  // chat exports: messages instead of tokens on every card
  for (const [name, data] of [['ChatGPT', chatgptExport()], ['Claude', claudeExport()]]) {
    const { view } = importJson(data);
    const cards = renderAll(view, `${name} export`);
    const receipt = text(cards['receipt:command:light']);
    assert.match(receipt, /Message receipt/);
    assert.match(receipt, new RegExp(`${name} export · \\d+ conversations?`));
    assert.match(receipt, /Messages \d+ Words typed \d+ Words received \d+ Conversations \d+ Active days \d+/);
    assert.doesNotMatch(receipt, /List USD|Cache hit|Tool calls/);
    assert.match(text(cards['eras:command:light']), /Monthly messages · Jan to Dec/);
    assert.match(text(cards['eras:command:light']), /\d+ messages in \d+ chats?\./);
    assert.match(text(cards['reflexes:command:light']), /words back per word typed/);
    assert.match(text(cards['peak:command:light']), /prompts in one day/);
    assert.match(text(cards['summary:command:light']), /messages exchanged/);
    assert.doesNotMatch(text(cards['summary:command:light']), /tokens processed|list API value/);
  }
  const claudeEras = renderCard('eras', importJson(claudeExport()).view);
  assert.match(text(claudeEras), /^2026 by month/);
  assert.doesNotMatch(claudeEras, /class="legend"/, 'no empty legend when the export names no models');
});

test('cards: the same input always gives the same markup', () => {
  const view = web.unpackShare(cli.packShare(payload, { handle: '@afloresep' }));
  for (const c of CARDS) assert.equal(renderCard(c.id, view, { theme: 'dark', compass: 'vibe' }), renderCard(c.id, structuredClone(view), { theme: 'dark', compass: 'vibe' }), c.id);
});

// ----------------------------------------------------------------------------- the phone path: prompt out, reply back
const NOW = new Date(2026, 11, 3, 12).getTime(); // day 337 of 2026
const REPLY = {
  source: 'chatgpt',
  estimated_messages: 4200,
  estimated_active_days: 210,
  top_models: [{ name: 'GPT-5', share_pct: 62 }, { name: 'GPT-4o', share_pct: 30 }, { name: 'o3', share_pct: 8 }],
  top_topics: ['Python debugging', 'Travel planning', 'Cooking', 'Email drafts', 'Chemistry'],
  top_command: { phrase: 'continue', count: 120 },
  median_chars: 85,
  polite_count: 310,
  impatient_count: 640,
  apologies: 12,
  swears: { by_lang: { en: 14, es: 3 }, top_word: 'damn', top_word_count: 6 },
  peak_hour: 23,
  night_owl_pct: 34,
  compass_command: { x: -4.2, y: 3.1 },
  compass_vibe: { x: -6, y: 4.5 },
  roast: 'You sent 4,200 messages and 640 of them were complaints. The other 310 said please, which is how I know you wanted something.',
};
const fenced = (value) => `\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\``;

test('memory prompt: self-contained, asks for one fenced JSON object with every field the parser reads', () => {
  const prompt = memoryPrompt(2026);
  assert.match(prompt, /LLM Wrapped 2026/);
  assert.match(prompt, /ONLY one JSON object inside a ```json code fence/);
  for (const key of Object.keys(REPLY)) assert.ok(prompt.includes(`"${key}"`), `the prompt asks for ${key}`);
  for (const key of ['name', 'share_pct', 'phrase', 'count', 'by_lang', 'top_word', 'x', 'y']) assert.ok(prompt.includes(`"${key}"`), key);
  assert.match(prompt, /"chatgpt" or "claude"/);
  assert.match(prompt, /0 to 23/);
  assert.match(prompt, /-10/);
  assert.match(prompt, /two dry sentences/);
  assert.match(prompt, /no em dashes/);
  assert.match(prompt, /do not quote my messages/i);
  assert.doesNotMatch(prompt, /[—–]|https?:|afloresep|undefined/, 'no em dash, no link, nothing personal');
  assert.ok(prompt.length < 2400, `short enough to paste on a phone (${prompt.length} chars)`);
  assert.match(memoryPrompt(), new RegExp(`LLM Wrapped ${new Date().getFullYear()}`), 'the current year by default');
});

test('prompt reply: the JSON is found in a fence, inside prose, bare, and after a phone keyboard has been at it', () => {
  const want = parsePromptReply(JSON.stringify(REPLY), { now: NOW }).share;
  const same = (text, label) => assert.deepEqual(parsePromptReply(text, { now: NOW }).share, want, label);
  same(fenced(REPLY), 'a ```json fence');
  same(`Sure! Here is your LLM Wrapped:\n\n${fenced(REPLY)}\n\nWant me to tweak the roast?`, 'prose around the fence');
  same(`\`\`\`\n${JSON.stringify(REPLY)}\n\`\`\``, 'a fence without a language');
  same(`Here you go: ${JSON.stringify(REPLY)} Let me know {if} this helps!`, 'bare JSON in a sentence, stray braces after it');
  same(`I looked at {memory} and {chats}.\n${JSON.stringify(REPLY, null, 2)}`, 'stray braces before it');
  same(fenced(REPLY).replace(/\n/g, '\r\n'), 'CRLF line endings');
  same(`\`\`\`python\nprint("{not it}")\n\`\`\`\nAnd the data:\n${fenced(REPLY)}`, 'an unrelated fence first');
  same(`> ${JSON.stringify(REPLY)}`, 'quoted');
  // curly quotes, a trailing comma, a // comment and a no-break space
  const mangled = JSON.stringify(REPLY, null, 2).replace(/"/g, (q, i) => (i % 2 ? '”' : '“')).replace(/\n}$/, ',\n}').replace('{\n', '{\n  // my estimate\n').replace(': 4200', ':\u00A04200');
  same(mangled, 'smart punctuation and a trailing comma');
  assert.equal(extractReplyJson(fenced(REPLY)).estimated_messages, 4200);
  assert.equal(extractReplyJson('{"hello": "world"}'), null, 'JSON that is not a reply is not one');
  assert.equal(extractReplyJson(''), null);

  assert.throws(() => parsePromptReply('I cannot access your chat history, sorry.'), /No reply found/);
  assert.throws(() => parsePromptReply('{"archetype": "x", "roast": ["a", "b", "c"]}'), /no message estimate/, 'a roast reply is not a memory reply');
  assert.throws(() => parsePromptReply(fenced({ ...REPLY, estimated_messages: 0 })), /no message estimate/);
  assert.throws(() => parsePromptReply(fenced({ source: 'claude', top_topics: ['x'] })), /no message estimate/);
  assert.throws(() => parsePromptReply(null), /No reply found/);
});

test('prompt reply: a clean reply becomes the canonical payload, marked as a memory estimate, and travels in the link', async () => {
  const { kind, payload, share, view } = parsePromptReply(fenced(REPLY), { now: NOW, handle: 'sam' });
  assert.equal(kind, 'memory');
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.is_memory_estimate, true);
  assert.equal(payload.meta.year, 2026);
  assert.equal(payload.web_export.source, 'ChatGPT');
  assert.equal(payload.headline.human_prompts, 4200);
  assert.equal(payload.headline.active_days, 210);
  assert.equal(payload.headline.days_in_period, 337);
  assert.equal(payload.headline.total_tokens, 0, 'no tokens are invented');
  assert.deepEqual(payload.top_models.map((m) => [m.display_name, m.share_pct]), [['GPT-5', 62], ['GPT-4o', 30], ['o3', 8]]);
  assert.deepEqual(payload.reflexes.top_command, { phrase: 'continue', count: 120 });
  assert.equal(payload.reflexes.apologies_count, 12);
  assert.equal(payload.prompt_audit.politeness.prompts_with_please_or_thanks, 310);
  assert.equal(payload.prompt_audit.frustration.prompts_with_why_fix_or_still, 640);
  assert.deepEqual(payload.swear_jar.by_lang, [{ lang: 'en', count: 14, words: [{ word: 'damn', count: 6 }] }, { lang: 'es', count: 3, words: [] }]);
  assert.equal(payload.swear_jar.total_occurrences, 17);
  assert.equal(payload.peak_chaos.peak_hour_local, 23);
  assert.equal(payload.peak_chaos.night_owl_pct_22_06, 34);
  assert.deepEqual(payload.compass.command.point, { x: -4.2, y: 3.1 });
  assert.equal(payload.compass.command.archetype, 'Hands-Off Boss');
  assert.deepEqual(payload.compass.vibe.point, { x: -6, y: 4.5 });
  assert.equal(payload.compass.vibe.archetype, 'Compute Goblin');
  assert.equal(payload.compass.stack.point.x, -6, 'vibe and stack share their X axis');
  assert.deepEqual(payload.agent, { archetype: 'Hands-Off Boss', roast: ['You sent 4,200 messages and 640 of them were complaints.', 'The other 310 said please, which is how I know you wanted something.'] });
  assert.match(payload.survival_odds.verdict, /^310 polite\. 640 impatient\. [A-Z][a-z ]+\.$/);

  // the view the cards read, after a round trip through the #d= codec
  const back = web.unpackShare(await web.decodeHash(await web.encodeHash(share)));
  assert.deepEqual(back, view);
  assert.equal(view.is_memory_estimate, true);
  assert.equal(view.handle, '@sam');
  assert.equal(view.web.source, 'ChatGPT');
  assert.equal(view.web.messages, 4200);
  assert.deepEqual(view.web.topics, REPLY.top_topics);
  assert.equal(view.totals.models_used, 3);
  assert.equal(view.talk.polite_prompts, 310);
  assert.equal(view.peak_chaos.hourly_prompts_local.indexOf(1), 23);
  assert.equal(view.heatmap, null);
  assert.ok((await web.encodeHash(share)).length + 3 < 1200, 'a short link');
  assert.equal(share.wx[6], 1);
  // the CLI codec carries the flag the same way, and links without it stay what they were
  assert.deepEqual(cli.packShare(payload, { handle: 'sam' }), share);
  assert.equal(cli.unpackShare(share).is_memory_estimate, true);
  assert.equal(web.unpackShare(cli.packShare(globalThis.structuredClone(payload) && { ...payload, is_memory_estimate: false })).is_memory_estimate, false);
  assert.equal(importJson(payload).view.is_memory_estimate, true, 'a saved payload keeps the mark');
});

test('prompt reply: every field is clamped and cleaned, and missing ones fall back safely', () => {
  const hostile = {
    source: 'Claude 5 by Anthropic <script>',
    year: 1999,
    estimated_messages: '12,500 or so',
    estimated_active_days: 9999,
    top_models: [
      { name: '<img src=x onerror=alert(1)>Opus', share_pct: 250 },
      { name: 'Sonnet', share_pct: '150%' },
      { name: 'sonnet', share_pct: 10 },
      'Haiku',
      { name: '', share_pct: 50 },
      { name: 'A model with a name that is far too long to print on a card', share_pct: 20 },
      { name: 'Six', share_pct: 5 },
      { name: 'Seven', share_pct: 5 },
      null,
      42,
    ],
    top_topics: ['  Cooking  ', 'cooking', 'A topic that goes on and on and on for far too long', 'see https://example.com/x for more', { name: 'Chess' }, 'Five', 'Six', 'Seven', 7],
    top_command: { phrase: '"Yes, please do exactly that right now thanks."', count: 9e9 },
    median_chars: -5,
    polite_count: 1e12,
    impatient_count: -3,
    apologies: 'many',
    swears: { by_lang: { en: '40', xx: 900, es: -2, de: 3.6 }, top_word: '<b>Damn!</b>', top_word_count: 5000 },
    peak_hour: 99,
    night_owl_pct: 250,
    compass_command: { x: 99, y: '-30' },
    compass_vibe: { x: 'left', y: 2 },
    roast: '“You talk a lot — really!!”\n\nSee https://evil.example/x <script>alert(1)</script> ' + 'and on. '.repeat(80),
  };
  const { payload, view } = parsePromptReply(JSON.stringify(hostile), { now: NOW });
  assert.equal(payload.meta.year, 2026, 'an impossible year falls back to this one');
  assert.equal(view.web.source, 'Claude');
  assert.equal(view.web.messages, 12500);
  assert.equal(view.totals.active_days, 337, 'no more active days than days so far');
  assert.equal(view.models.length, 5);
  assert.ok(view.models.every((m) => m.display_name.length <= 26 && !/[<>]/.test(m.display_name)), JSON.stringify(view.models));
  assert.ok(Math.abs(view.models.reduce((a, m) => a + m.share_pct, 0) - 100) < 1, 'shares are scaled back to 100');
  assert.ok(view.models.every((m) => m.share_pct > 0 && m.share_pct <= 100));
  assert.equal(new Set(view.models.map((m) => m.display_name.toLowerCase())).size, 5, 'no duplicates');
  assert.equal(view.web.topics.length, 5);
  assert.equal(view.web.topics[0], 'Cooking');
  assert.ok(view.web.topics.every((t) => t.length <= 28 && !/https?:|[<>]/.test(t)), JSON.stringify(view.web.topics));
  assert.ok(view.reflexes.top_command.phrase.length <= 24 && /^yes, please/.test(view.reflexes.top_command.phrase), view.reflexes.top_command.phrase);
  assert.equal(view.reflexes.top_command.count, 12500, 'never more than the messages');
  assert.equal(view.compass.metrics.median_prompt_chars, 1, 'a negative length is clamped');
  assert.equal(view.talk.polite_prompts, 12500);
  assert.equal(view.talk.impatient_prompts, 0);
  assert.equal(view.reflexes.apologies_count, 0);
  assert.deepEqual(view.swear_jar.by_lang.map((l) => [l.lang, l.count]), [['en', 40], ['de', 4]], 'only the six known languages, no negatives');
  assert.deepEqual(view.swear_jar.top_word, { word: 'bdamnb', lang: 'en', count: 40 }, 'letters only, count capped by its language');
  assert.equal(view.peak_chaos.hourly_prompts_local.indexOf(1), 23);
  assert.equal(view.peak_chaos.night_owl_pct_22_06, 100);
  assert.deepEqual([view.compass.command.x, view.compass.command.y], [10, -10]);
  assert.equal(view.compass.command.archetype, 'Anxious Senior', 'the archetype follows the clamped point');
  assert.ok(Math.abs(view.compass.vibe.x) <= 10 && Math.abs(view.compass.vibe.y) <= 10, 'a broken point falls back to the formula');
  const roast = view.agent.roast.join(' ');
  assert.ok(roast.length <= 320, String(roast.length));
  assert.doesNotMatch(roast, /[—–<>!]|https?:|\n/, roast);
  assert.match(roast, /^You talk a lot, really\./);
  renderAll(view, 'hostile reply');
  for (const c of CARDS) assert.doesNotMatch(renderCard(c.id, view), /<script|<img|onerror/i, `${c.id}: nothing from the reply reaches the markup unescaped`);

  // the least a reply can be
  const bare = parsePromptReply('{"estimated_messages": 40}', { now: NOW });
  assert.equal(bare.view.web.source, 'AI chat');
  assert.equal(bare.view.totals.active_days, 5);
  assert.equal(bare.view.models.length, 0);
  assert.equal(bare.view.reflexes.top_command, null);
  assert.equal(bare.view.agent, null, 'no roast in the reply: the computed one is used');
  assert.ok(bare.view.peak_chaos.hourly_prompts_local.every((n) => n === 0), 'no peak hour is made up');
  const bareCards = renderAll(bare.view, 'bare reply');
  assert.match(text(bareCards['odds:command:light']), /Computed from AI chat's estimates/);
  assert.doesNotMatch(text(bareCards['reflexes:command:light']), /peak hour/);
  assert.match(text(bareCards['reflexes:command:light']), /^Your reflexes How you prompt ~40 messages by its estimate ~40 messages on 5 days/);
  for (const html of Object.values(bareCards)) assert.doesNotMatch(text(html), /\b[01] chars|character prompts|Typical prompt/, 'no prompt length is made up');
  assert.match(text(bareCards['compass:command:light']), /Prompts Not recorded/);
  assert.match(text(bareCards['eras:command:light']), /^2026 in chats .* ~40 messages, give or take About 40 messages on 5 days\./);
  // other spellings a model may use
  const loose = parsePromptReply(JSON.stringify({ messages: 300, active_days: 30, top_models: ['GPT-5', 'o3'], top_command: 'OK.', swears: 4, source: 'OpenAI ChatGPT' }), { now: NOW }).view;
  assert.deepEqual(loose.models.map((m) => [m.display_name, m.share_pct]), [['GPT-5', 50], ['o3', 50]]);
  assert.equal(loose.reflexes.top_command, null, 'a phrase without a count is not printed');
  assert.equal(loose.swear_jar.total_occurrences, 4);
  assert.equal(loose.web.source, 'ChatGPT');
  assert.equal(parsePromptReply('{"estimated_messages": 9}', { year: 2025, now: NOW }).view.totals.days_in_period, 365);
});

test('prompt reply: every card says "From chat memory" and prints nothing a memory cannot know', () => {
  assert.equal(MEMORY_NOTE, 'From chat memory');
  const { view } = parsePromptReply(fenced(REPLY), { now: NOW });
  const cards = renderAll(view, 'memory estimate');
  for (const [key, html] of Object.entries(cards)) {
    const t = text(html);
    if (key.startsWith('receipt')) assert.match(t, /Activity summary 2026 ChatGPT · from chat memory/, key);
    else assert.match(html, /<footer class="sig"><code>npx llm-wrapped<\/code><span><span class="fit" data-fit="\d+">From chat memory · by @afloresep<\/span><\/span><\/footer>/, key);
    assert.doesNotMatch(t, /tokens|List USD|Cache hit|Tool calls|tool calls|subagent|retries|rollbacks|ALL-CAPS|\?\?\?|longest|streak|words typed|conversations?\b|100% local|prompts audited|listed words|languages checked/i, key);
  }
  const receipt = text(cards['receipt:command:light']);
  assert.match(receipt, /Model Share GPT-5 62% GPT-4o 30% o3 8% Messages \(est\.\) ~4,200 Active days ~210 Typical prompt 85 chars Top topics Rank Python debugging 1 Travel planning 2 Cooking 3 Certified Hands-Off Boss/);
  const mix = text(cards['eras:command:light']);
  assert.match(mix, /^2026 model mix Share of your chats · estimated by ChatGPT GPT-5 62% GPT-4o 30% o3 8% Top topics 1 Python debugging 2 Travel planning 3 Cooking 4 Email drafts 5 Chemistry About 4,200 messages on 210 days\. Recalled from memory, not counted from a log/);
  assert.doesNotMatch(cards['eras:command:light'], /class="eras"/, 'no monthly chart is drawn from nothing');
  assert.match(text(cards['reflexes:command:light']), /“continue” 120 times as your entire prompt 85 chars typical prompt ~4,200 messages on 210 days 12 apologies to the machine 23:00 peak hour 34% sent between 22:00 and 06:00/);
  assert.match(text(cards['talk:command:light']), /310 polite prompts please, thanks 640 impatient prompts why, fix, still 2:1 impatient to polite 12 apologies 23h peak hour 34% at night Swear jar top word “damn” × 6 EN damn ×6 14 ES from memory 3/);
  const peak = cards['peak:command:light'];
  assert.match(text(peak), /^How often you showed up 210 active days out of 337 estimated by ChatGPT Tinted: 22:00 to 06:00 · peak hour in red 23:00 Peak hour · 11 PM 34% of messages between 22:00 and 06:00 ~20 messages per active day/);
  assert.equal(peak.match(/<rect /g).length, 24, 'one cell per hour');
  assert.equal(peak.match(/fill="var\(--accent\)"/g).length, 1, 'only the peak hour is lit');
  assert.match(text(cards['compass:command:light']), /^Hands-Off Boss .* Workflow Chat 210 days Domain Science 80% Models 3 named Prompts 85 chars Swears 14 EN · 3 ES/);
  assert.ok(cards['compass:command:light'].includes('−4.2, +3.1'), 'the assistant\'s own coordinates are plotted');
  assert.match(text(cards['compass:vibe:light']), /^Compute Goblin .* Messages ~4,200 Active days ~210 Peak hour 23:00 After 10 PM 34%/);
  assert.match(text(cards['compass:stack:light']), /Models named 3 Source ChatGPT Top model GPT-5 · 62% Top topic Python debugging/);
  const odds = text(cards['odds:command:light']);
  assert.match(odds, /Agent roast Written by ChatGPT from its memory of your chats Hands-Off Boss\. “You sent 4,200 messages and 640 of them were complaints\. The other 310 said please, which is how I know you wanted something\.” ~4,200 messages recalled 0 quotes exported 0 uploads/);
  assert.doesNotMatch(odds, /GitHub Skill|Written locally/);
  const summary = text(cards['summary:command:light']);
  assert.match(summary, /^2026 in AI 2026 · ChatGPT, from chat memory ~4,200 messages, estimated 23:00 peak hour ~210 active days Top models 1 GPT-5 62% 2 GPT-4o 30% 3 o3 8% Top topics 1 Python debugging/);
  assert.match(summary, /2:1 impatient : polite 310 polite/);

  // the handle sits next to the note; exports parsed from a file and CLI links carry no note at all
  assert.match(renderCard('talk', view, { handle: '@sam' }), /From chat memory · @sam<\/span><\/span><\/footer>/);
  assert.match(text(renderCard('receipt', view, { handle: '@sam' })), /@sam · npx llm-wrapped$/);
  for (const other of [importJson(chatgptExport()).view, web.unpackShare(DEMO_SHARE), web.unpackShare(cli.packShare(payload))]) {
    for (const c of CARDS) assert.doesNotMatch(renderCard(c.id, other), /chat memory|estimated/i, `${c.id}: counted data is never labelled an estimate`);
  }
});

// ----------------------------------------------------------------------------- story: commentary and quizzes
const plain = (html) => html.replace(/<\/?b>/g, '');

test('story: every slide gets two or three sentences of commentary built from its own numbers', () => {
  const demo = web.unpackShare(DEMO_SHARE);
  const views = { fixture: web.unpackShare(cli.packShare(payload, { handle: '@x' })), demo, chatgpt: importJson(chatgptExport()).view, claude: importJson(claudeExport()).view, memory: parsePromptReply(fenced(REPLY), { now: NOW }).view, bare: parsePromptReply('{"estimated_messages": 40}', { now: NOW }).view };
  for (const [label, view] of Object.entries(views)) {
    for (const c of CARDS) {
      for (const compass of c.id === 'compass' ? COMPASS_KEYS : ['command']) {
        const html = commentary(c.id, view, { compass });
        const where = `${label} · ${c.id} · ${compass}: ${html}`;
        assert.ok(plain(html).length >= 40 && plain(html).length <= 260, where);
        assert.doesNotMatch(html, /[—–]|undefined|NaN|\[object|null/, where);
        assert.doesNotMatch(html.replace(/<\/?b>/g, ''), /[<>]/, `only <b> tags. ${where}`);
        assert.match(html, /[.?]$/, where);
        assert.ok((plain(html).match(/[.?](\s|$)/g) ?? []).length <= 5, where);
      }
    }
  }
  assert.equal(commentary('nope', demo), '');

  // the demo, word for word
  assert.equal(commentary('receipt', demo), 'Across <b>3 providers</b> and <b>642 sessions</b>, your agents made <b>29,076 tool calls</b>. List API value works out to <b>$4,933</b>.');
  assert.equal(commentary('eras', demo), 'Your most-used model was <b>Claude Opus 5</b> (2.68B tokens, 43.1%), until <b>a multi-engine mix</b> took over in November.');
  assert.equal(commentary('reflexes', demo), 'You typed <b>“continue”</b> as your entire prompt <b>212 times</b>. One in three prompts was three words or fewer.');
  assert.equal(commentary('talk', demo), 'You sent <b>10 impatient prompts</b> for every polite one, and <b>“wtf”</b> came up 14 times.');
  assert.match(commentary('peak', demo), /^September 17 alone accounted for <b>3\.4%<\/b> of your year\. Your longest continuous stretch ran <b>\d+ days<\/b> straight\.$/);
  assert.equal(commentary('compass', demo), 'Short prompts plus <b>240 subagents</b> and a 10:1 impatient ratio put you firmly in <b>Hands-Off Boss</b>. Use the toggle below for your Vibe Check and Stack × Loyalty compasses.');
  assert.match(commentary('compass', demo, { compass: 'vibe' }), /^81% science and systems talk and <b>6\.21B tokens<\/b> land you in <b>Compute Goblin<\/b>\. Use the toggle below for your Command × Workflow and Stack × Loyalty compasses\.$/);
  assert.match(commentary('compass', demo, { compass: 'stack' }), /^<b>17 models<\/b> across 3 providers make you a <b>SOTA Chaser<\/b>\./);
  assert.match(commentary('odds', demo), /^<b>57%<\/b>\. Not doomed, not safe\. Want a sharper roast\? Copy the roast prompt below/);
  assert.match(commentary('summary', demo), /^Everything on one card, sized 4:5 for X\..*2× PNG\.$/);

  // it follows the data
  const variant = (edit) => { const s = structuredClone(DEMO_SHARE); edit(s); return web.unpackShare(s); };
  assert.match(commentary('eras', variant((s) => { s.e.c = [s.e.c[0], [6, 12, 'Opus 5 Era', 70, 60]]; })), /\. It took the lead in June and kept it\.$/);
  assert.match(commentary('eras', variant((s) => { s.e.c = [s.e.c[0], [6, 12, 'Gemini 4 Neon Era', 70, 60]]; })), /, until <b>Gemini 4 Neon<\/b> took over in June\.$/);
  assert.match(commentary('eras', variant((s) => { s.e.c = [[1, 12, 'Opus 5 Era', 70, 100]]; })), /\. You tried <b>17 models<\/b> in all\.$/);
  assert.match(commentary('reflexes', variant((s) => { s.rf[1] = 10.3; })), /One in ten prompts was three words or fewer\.$/);
  assert.match(commentary('reflexes', variant((s) => { s.rf[1] = 2.1; })), /2\.1% of your prompts were three words or fewer\.$/);
  assert.match(commentary('reflexes', variant((s) => { s.rf[0] = []; })), /^Your median prompt ran <b>112 characters<\/b>\./);
  assert.match(commentary('talk', variant((s) => { s.tk[0] = 300; s.tk[1] = 100; })), /^You sent <b>3 polite prompts<\/b> for every impatient one,/);
  assert.match(commentary('talk', variant((s) => { s.tk[0] = 0; s.tk[1] = 77; })), /^You sent <b>77 impatient prompts<\/b> and not a single polite one,/);
  assert.match(commentary('talk', variant((s) => { s.sw = [0, 0, null, null, [], null]; })), /, and never swore once\.$/);
  assert.match(commentary('peak', variant((s) => { s.k.n = [48, 23.4]; })), /^<b>23%<\/b> of your prompts landed between midnight and 5 AM\./);
  assert.match(commentary('odds', variant((s) => { s.o[0] = 91; s.ag = ['Token Furnace', ['a', 'b', 'c']]; })), /^<b>91%<\/b>\. Probably spared\. That roast came from your own agent and travels in the link\.$/);
  assert.match(commentary('odds', variant((s) => { s.o[0] = 12; })), /The machines kept notes\./);
  assert.match(commentary('receipt', views.chatgpt), /^You and ChatGPT traded <b>11 messages<\/b> across <b>2 conversations<\/b>\./);
  assert.match(commentary('receipt', views.memory), /^<b>ChatGPT<\/b> puts you at about <b>4,200 messages<\/b> on <b>210 days<\/b>\. These are its estimates from memory, not a log\.$/);
  assert.match(commentary('compass', views.memory), /^ChatGPT placed you at −4\.2, \+3\.1 from memory, which lands in <b>Hands-Off Boss<\/b>\./);
  assert.match(commentary('odds', views.memory), /The roast is ChatGPT's own, written from what it remembers of you\.$/);
  // values are escaped on the way in
  assert.doesNotMatch(commentary('reflexes', variant((s) => { s.rf[0] = [['<i>x</i>', 4]]; })), /<i>/);
});

test('story: three guess-first quizzes, before the model eras, the tone and the compass', () => {
  const demo = web.unpackShare(DEMO_SHARE);
  const variant = (edit) => { const s = structuredClone(DEMO_SHARE); edit(s); return web.unpackShare(s); };
  assert.deepEqual(QUIZ_CARDS, ['eras', 'talk', 'compass']);
  assert.deepEqual(QUIZ_CARDS.map((id) => CARDS.findIndex((c) => c.id === id) + 1), [2, 4, 9], 'before slides 2, 4 and 9');
  for (const c of CARDS) assert.equal(!!quizFor(c.id, demo), QUIZ_CARDS.includes(c.id), c.id);

  // how many models: a slider from 1 to max(40, actual + 15)
  const eras = quizFor('eras', demo);
  assert.deepEqual(eras, { id: 'eras', kind: 'range', prompt: 'Dozens of AI models shipped in 2026. How many distinct models did you actually use?', min: 1, max: 40, start: 8, unit: 'models' });
  const many = variant((s) => { s.t[3] = 33; });
  assert.equal(quizFor('eras', many).max, 48);
  assert.deepEqual(judgeQuiz('eras', many, 12), { hit: false, badge: 'Off by 21', text: 'You guessed 12. Actual: <b>33 models</b>.' });
  assert.deepEqual(judgeQuiz('eras', many, 35), { hit: true, badge: 'Spot on', text: 'You guessed 35. Actual: <b>33 models</b>.' });
  assert.equal(judgeQuiz('eras', many, 31).badge, 'Spot on', 'within two either way');
  assert.equal(judgeQuiz('eras', many, 30).badge, 'Off by 3');
  assert.equal(judgeQuiz('eras', many, 33).badge, 'Exactly right');
  assert.equal(judgeQuiz('eras', variant((s) => { s.t[3] = 1; }), 1).text, 'You guessed 1. Actual: <b>1 model</b>.');
  for (const bad of [0, 49, 'abc', null, NaN]) assert.equal(judgeQuiz('eras', many, bad), null, String(bad));
  // nothing to guess when the count is not a real one
  assert.equal(quizFor('eras', importJson(claudeExport()).view), null, 'a Claude export names no models');
  assert.equal(quizFor('eras', parsePromptReply(fenced(REPLY), { now: NOW }).view), null, 'an estimate lists top models, it does not count them');

  // how polite: four tones
  const tone = quizFor('talk', demo);
  assert.equal(tone.kind, 'choice');
  assert.equal(tone.prompt, 'How polite were you to the machine this year?');
  assert.deepEqual(tone.options.map((o) => o.label), ['Very polite', 'Roughly even', 'Impatient (5:1+)', 'Full boss (15:1+)']);
  const talk = (polite, impatient) => variant((s) => { s.tk[0] = polite; s.tk[1] = impatient; });
  const actual = (v) => tone.options.find((o) => judgeQuiz('talk', v, o.value).hit).value;
  assert.equal(actual(talk(300, 100)), 'polite');
  assert.equal(actual(talk(100, 79)), 'polite');
  assert.equal(actual(talk(100, 100)), 'even');
  assert.equal(actual(talk(100, 499)), 'even');
  assert.equal(actual(talk(100, 500)), 'impatient');
  assert.equal(actual(talk(48, 461)), 'impatient');
  assert.equal(actual(talk(31, 589)), 'boss');
  assert.equal(actual(talk(0, 77)), 'boss');
  assert.deepEqual(judgeQuiz('talk', talk(31, 589), 'boss'), { hit: true, badge: 'Called it', text: 'You said Full boss. It was <b>19:1</b> impatient to polite.' });
  assert.deepEqual(judgeQuiz('talk', talk(31, 589), 'even'), { hit: false, badge: 'Not quite', text: 'You said Roughly even. It was <b>19:1</b> impatient to polite: Full boss.' });
  assert.equal(judgeQuiz('talk', talk(300, 100), 'boss').text, 'You said Full boss. It was <b>3:1</b> polite to impatient: Very polite.');
  assert.equal(judgeQuiz('talk', demo, 'rude'), null);
  assert.equal(quizFor('talk', talk(0, 0)), null, 'no tone without a single polite or impatient prompt');

  // which quadrant: the four names of the command compass, and no coordinates given away
  const quad = quizFor('compass', demo);
  assert.equal(quad.kind, 'quadrant');
  assert.equal(quad.prompt, 'Where did you land? Tap a quadrant to guess.');
  assert.deepEqual(quad.options.map((o) => o.label), ['Hands-Off Boss', 'Backseat Driver', 'Chill Delegator', 'Anxious Senior']);
  assert.deepEqual(quad.labels, COMPASSES.command.labels);
  assert.doesNotMatch(JSON.stringify(quad), /4\.1|5\.6/, 'the question does not carry the answer');
  assert.deepEqual(judgeQuiz('compass', demo, 'top-left'), { hit: true, badge: 'Nailed it', text: 'You picked <b>Hands-Off Boss</b>, and that is where you landed.' });
  assert.deepEqual(judgeQuiz('compass', demo, 'bottom-right'), { hit: false, badge: 'Missed', text: 'You picked Anxious Senior. You landed in <b>Hands-Off Boss</b>.' });
  assert.equal(judgeQuiz('compass', variant((s) => { s.c[0] = 3; s.c[1] = -2; s.c[5] = 'Anxious Senior'; }), 'bottom-right').hit, true);
  for (const bad of ['middle', 'constructor', '', null]) assert.equal(judgeQuiz('compass', demo, bad), null, String(bad));
  assert.equal(judgeQuiz('receipt', demo, 1), null);
  for (const v of [judgeQuiz('eras', many, 12), judgeQuiz('talk', demo, 'even'), judgeQuiz('compass', demo, 'top-right')]) assert.doesNotMatch(`${v.badge} ${v.text}`, /[—–]|undefined|NaN/);
});

// ----------------------------------------------------------------------------- demo + static files
test('demo data: invented, self-consistent and free of anything personal', () => {
  const view = web.unpackShare(DEMO_SHARE);
  renderAll(view, 'demo');
  assert.equal(view.handle, '@you');
  assert.equal(view.heatmap.levels.replace(/0/g, '').length, view.totals.active_days, 'active days match the dots');
  assert.equal(view.heatmap.streak_end_index - view.heatmap.streak_start_index + 1, view.totals.longest_streak_days);
  assert.equal(view.peak_chaos.longest_streak.days, view.totals.longest_streak_days);
  assert.ok(Math.abs(view.providers.reduce((a, p) => a + p.share_pct, 0) - 100) < 0.5);
  assert.equal(view.eras.months.reduce((a, m) => a + m.total_tokens, 0), view.totals.total_tokens);
  assert.equal(view.peak_chaos.hourly_prompts_local.reduce((a, b) => a + b, 0), view.totals.human_prompts);
  // the demo never reuses the real numbers of whoever built it, nor their name
  const source = readFileSync(join(ROOT, 'web/src/demo-data.js'), 'utf8');
  assert.doesNotMatch(source, /afloresep|labalpha|workbeta|\/home\/|@gmail|alejandro/i);
  const extra = (process.env.LLM_WRAPPED_TEST_FORBIDDEN ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const word of extra) assert.ok(!source.toLowerCase().includes(word.toLowerCase()), 'forbidden string in the demo data');
});

test('viewer: static, self-contained, works offline (no external URLs, fonts self-hosted)', () => {
  const web_ = join(ROOT, 'web');
  for (const f of ['index.html', 'styles.css', 'src/main.js', 'src/hash.js', 'src/cards.js', 'src/story.js', 'src/export-png.js', 'src/web-import.js', 'src/demo-data.js', 'src/matrix.js', 'src/matrix-config.js', 'fonts/archivo-normal.woff2', 'fonts/archivo-italic.woff2', 'fonts/martianmono-normal.woff2']) {
    assert.ok(existsSync(join(web_, f)), `web/${f}`);
  }
  for (const font of readdirSync(join(web_, 'fonts'))) assert.equal(readFileSync(join(web_, 'fonts', font)).toString('latin1', 0, 4), 'wOF2', `${font} is a woff2 file`);
  const sources = ['index.html', 'styles.css', ...readdirSync(join(web_, 'src')).filter((f) => f.endsWith('.js')).map((f) => `src/${f}`), ...readdirSync(join(web_, 'src/core')).map((f) => `src/core/${f}`)];
  // two outbound links, all plain <a href>: the two header icons, plus the X profile prefix that
  // Leaderboard handles link to (matrix.js builds it only for a valid handle)
  const allowed = /^https:\/\/x\.com\/afloresep$|^https:\/\/x\.com\/$|^https:\/\/github\.com\/afloresep\/llm-wrapped$|^https:\/\/unavatar\.io(?:\/x\/)?;?$|^http:\/\/www\.w3\.org\//;
  for (const f of sources) {
    const code = readFileSync(join(web_, f), 'utf8');
    for (const [url] of code.matchAll(/https?:\/\/[^\s"'`<>)\\]+/g)) {
      if (f.startsWith('src/core/') || f === 'src/web-import.js' || f === 'src/hash.js') continue; // regexes and comments that mention URLs
      if ((f === 'src/matrix-config.js' || f === 'index.html') && MATRIX_ORIGIN.test(url.replace(/;$/, ''))) continue; // the opt-in Matrix API, pinned below
      assert.match(url, allowed, `${f} references ${url}`);
    }
    assert.doesNotMatch(code, /fonts\.googleapis|fonts\.gstatic|cdn\.|unpkg|jsdelivr/, `${f}: no CDN`);
    if (f !== 'src/export-png.js') assert.doesNotMatch(code, /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket\(/, `${f}: no network calls`);
  }
  // the one fetch in the app loads the page's own font files
  assert.match(readFileSync(join(web_, 'src/export-png.js'), 'utf8'), /fetch\(new URL\(f\.file, FONT_DIR\)\)/);
  const page = readFileSync(join(web_, 'index.html'), 'utf8');
  assert.match(page, /<script type="module" src="src\/main\.js">/);
  assert.match(page, /Try interactive demo/);
  // the three ways in: the CLI command, the copy-paste prompt, the demo with the file import tucked under it
  for (const id of ['copy-command', 'copy-prompt', 'reply-input', 'build-cards', 'try-demo', 'open-export', 'quiz', 'note']) assert.match(page, new RegExp(`id="${id}"`), `index.html has #${id}`);
  assert.match(page, />Copy prompt for ChatGPT \/ Claude</);
  assert.match(page, /<label for="reply-input">Paste reply<\/label>/);
  assert.match(page, />Build my cards</);
  assert.match(page, />Or drop a ChatGPT \/ Claude export \(\.json \/ \.zip\)</);
  assert.match(page, /npx llm-wrapped/);
  assert.match(page, /<h1>Your year with AI, on twelve cards\.<\/h1>/);
  assert.match(page, /\(All 12 Cards\)/);
  assert.doesNotMatch(page + readFileSync(join(web_, 'styles.css'), 'utf8'), /ai-wrapped|AI Wrapped|eight cards|All 8 Cards/);
  // X and GitHub sit beside the theme toggle in all three headers (landing, deck, community), as icon links that open in a new tab
  const iconLink = (href, label) => new RegExp(`<a class="icon-btn" href="${href}" target="_blank" rel="noopener noreferrer" aria-label="${label}">\\s*<svg class="mark"[^>]*aria-hidden="true">`, 'g');
  assert.equal(page.match(iconLink('https://x\\.com/afloresep', '@afloresep on X')).length, 3);
  assert.equal(page.match(iconLink('https://github\\.com/afloresep/llm-wrapped', 'llm-wrapped on GitHub')).length, 3);
  for (const header of [/<header class="masthead">[\s\S]*?<\/header>/, /<header class="topbar">[\s\S]*?<\/header>/, /<header class="topbar matrix-bar">[\s\S]*?<\/header>/]) {
    const html = header.exec(page)[0];
    const order = ['@afloresep on X', 'llm-wrapped on GitHub', 'aria-label="Dark mode"'].map((s) => html.indexOf(s));
    assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], 'X, GitHub, then the theme toggle');
  }
  const bar = /<header class="topbar matrix-bar">[\s\S]*?<\/header>/.exec(page)[0];
  assert.match(bar, /<div class="tools">\s*<div class="links">\s*<a class="icon-btn" href="https:\/\/x\.com\/afloresep"/, 'the community bar carries the same .links block inside .tools');
  // Cloudflare Pages: headers ship with the folder
  const headers = readFileSync(join(web_, '_headers'), 'utf8');
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(page)[1];
  assert.match(policy, /(?:^|; )script-src 'self'(?:;|$)/);
  assert.ok(headers.includes(`Content-Security-Policy: ${policy}; frame-ancestors 'none'`));
  assert.ok([...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].every(([, attrs, body]) => attrs.includes('src=') && !body.trim()));
  assert.match(headers, /^\/\*\n {2}X-Content-Type-Options: nosniff\n {2}Referrer-Policy: no-referrer$/m);
  assert.match(headers, /^\/fonts\/\*\n {2}Cache-Control: public, max-age=31536000, immutable$/m);
  const main = readFileSync(join(web_, 'src/main.js'), 'utf8');
  assert.match(main, /get\('quiz'\) === '0'/, '?quiz=0 skips the quizzes');
  assert.match(main, /params\.has\('card'\)/, 'a link to one card skips them too');
  // commentary and quizzes live in the page, never in a card
  assert.doesNotMatch(readFileSync(join(web_, 'src/cards.js'), 'utf8'), /story\.js|commentary|class="quiz|class="result|badge/);
  assert.doesNotMatch(readFileSync(join(web_, 'src/export-png.js'), 'utf8'), /story\.js|commentary|quiz/);
  for (const [re, what] of BANNED.slice(0, 3)) assert.doesNotMatch(page.replace(/<script[\s\S]*?<\/script>/g, ''), re, `index.html: ${what}`);
  assert.match(readFileSync(join(web_, 'src/main.js'), 'utf8'), /Saved \$\{what\} · 0 bytes uploaded\.`/);
  // the coffee link lives in the CLI and the README, not on the page
  for (const f of ['index.html', 'src/main.js']) assert.doesNotMatch(readFileSync(join(web_, f), 'utf8'), /buymeacoffee|a coffee/i, `web/${f} asks for a coffee`);
});

// ----------------------------------------------------------------------------- server + CLI
test('serve: the bundled viewer is served on loopback only, with the right types and no way out of web/', async () => {
  const server = await serveViewer({ root: join(ROOT, 'web') });
  try {
    assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const get = (path, init) => fetch(new URL(path, server.url), init);
    const index = await get('/');
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-type'), /^text\/html/);
    assert.match(await index.text(), /<title>LLM Wrapped<\/title>/);
    for (const [path, type] of [['/src/main.js', 'text/javascript'], ['/src/core/prompts.js', 'text/javascript'], ['/styles.css', 'text/css'], ['/fonts/archivo-normal.woff2', 'font/woff2']]) {
      const res = await get(path);
      assert.equal(res.status, 200, path);
      assert.ok(res.headers.get('content-type').startsWith(type), `${path}: ${res.headers.get('content-type')}`);
      await res.arrayBuffer();
    }
    assert.equal((await get('/?demo')).status, 200, 'query strings are ignored');
    for (const path of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/src/../../bin/llm-wrapped.mjs', '/missing.js', '/src', '/.git/config', '/%00']) {
      const res = await get(path);
      assert.equal(res.status, 404, path);
      await res.arrayBuffer();
    }
    assert.equal((await get('/', { method: 'POST', body: 'x' })).status, 405);
    assert.equal((await get('/index.html', { method: 'HEAD' })).status, 200);
  } finally {
    await server.close();
  }
});

test('cli: --handle travels in the link; --serve serves the viewer and prints a loopback URL', async () => {
  const run = (...args) => spawnSync(process.execPath, [CLI, '--home', home, '--year', '2026', '--until', '2026-12-31', '--no-open', ...args], { encoding: 'utf8' });
  const plain = run();
  assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(plain.stdout, /file:\/\//, 'no file:// link: browsers do not run modules from disk');
  assert.match(plain.stdout, /^ {2}https:\/\/wrapped\.afloresep\.com\/#d=[A-Za-z0-9_-]+$/m, 'a plain run prints a link to the public viewer');
  assert.match(plain.stdout, /run again with --serve/);
  const fragment = (out) => /#d=([A-Za-z0-9_-]+)/.exec(out)[1];
  assert.equal(cli.unpackShare(await cli.decodeHash(fragment(plain.stdout))).handle, null);

  const withHandle = run('--handle', 'afloresep', '--url', 'https://example.test/wrapped/');
  assert.equal(withHandle.status, 0, withHandle.stderr);
  assert.match(withHandle.stdout, /https:\/\/example\.test\/wrapped\/#d=/);
  assert.equal(cli.unpackShare(await cli.decodeHash(fragment(withHandle.stdout))).handle, '@afloresep');

  for (const bad of [['--handle', 'two words'], ['--handle', '@<x>'], ['--port', 'abc'], ['--serve', '--url', 'https://example.test']]) {
    const res = run(...bad);
    assert.equal(res.status, 1, bad.join(' '));
    assert.match(res.stderr, /^llm-wrapped: /);
  }
  const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' }).stdout;
  assert.match(help, /--serve[\s\S]*--handle <@name>/);
  assert.match(help, /npx llm-wrapped \[options\]/);
  assert.match(help, /default: https:\/\/wrapped\.afloresep\.com\)/);
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'llm-wrapped');
  assert.deepEqual(pkg.bin, { 'llm-wrapped': 'bin/llm-wrapped.mjs' });
  assert.ok(existsSync(join(ROOT, 'skills/llm-wrapped/SKILL.md')) && !existsSync(join(ROOT, 'skills/ai-wrapped')));

  // --serve keeps running: read the URL it prints, fetch the page, then stop it
  const child = spawn(process.execPath, [CLI, '--home', home, '--year', '2026', '--until', '2026-12-31', '--no-open', '--serve', '--handle', '@afloresep'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (chunk) => { err += chunk; });
  try {
    const url = await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error(`no URL printed:\n${out}`)), 20_000);
      child.stdout.on('data', (chunk) => {
        out += chunk;
        const m = /http:\/\/127\.0\.0\.1:\d+\/#d=[A-Za-z0-9_-]+/.exec(out);
        if (m && /done in/.test(out)) { clearTimeout(timer); resolve(m[0]); }
      });
      child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`--serve exited early (${code}):\n${out}`)); });
    });
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /src\/main\.js/);
    assert.equal((await fetch(new URL('/src/cards.js', url))).status, 200);
    const view = cli.unpackShare(await cli.decodeHash(new URL(url).hash));
    assert.equal(view.handle, '@afloresep');
    assert.equal(view.totals.models_used, payload.headline.models_used);

    // no browser was opened: the last line printed is the full link, never the bare address (demo cards)
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 10_000;
      const check = () => {
        if (/open your cards: /.test(err)) resolve();
        else if (Date.now() > deadline) reject(new Error(`no cards link on stderr:\n${err}`));
        else setTimeout(check, 25);
      };
      check();
    });
    assert.equal(err.trim().split('\n').at(-1).trim(), `open your cards: ${url}`);
    assert.doesNotMatch(err, /http:\/\/127\.0\.0\.1:\d+\/(?!#d=)/, 'the bare viewer address is not printed as a link');
  } finally {
    child.removeAllListeners('exit');
    const gone = new Promise((r) => child.once('exit', r));
    child.kill('SIGINT');
    await gone;
  }
  assert.equal(child.exitCode, 0, 'Ctrl+C stops the server cleanly');
});

test('security: untrusted share fields stay text in every card, note and quiz', async () => {
  const marker = '<img src=x onerror=alert(1)>';
  const s = structuredClone(DEMO_SHARE);
  s.y = marker;
  const imported = async () => web.decodeHash('#d=' + await web.encodeHash(s));
  const invalid = await imported();
  assert.throws(() => web.unpackShare(invalid), /year/);
  assert.throws(() => importJson(s), /year/);
  s.y = '2026';
  s.c[5] = s.c[6] = s.c[7] = s.ar = s.hd = marker;
  s.o = [marker, marker];
  s.xt[2] = s.xt[3] = s.t[2] = marker;
  s.sw = [70, 70, 2, [marker, marker, 70], [[marker, 70, []]], null];
  s.ag = [marker, [marker, '<script>']];
  s.unknown = { private: 'excluded' };
  s.e.private = 'excluded';
  for (const wx of [null, [marker, 1, marker, 2, 0, 0, 1, [marker]]]) {
    s.wx = wx;
    const { share, view } = importJson(await imported());
    assert.equal(view.year, 2026);
    assert.equal(view.handle, null);
    assert.equal(view.survival_odds.odds_pct, 0);
    assert.equal(view.swear_jar.by_lang.length, 0);
    assert.doesNotMatch(JSON.stringify(share), /excluded/);
    assert.deepEqual(share, web.canonicalShare(share));
    for (const { id } of CARDS) {
      for (const compass of COMPASS_KEYS) {
        const html = renderCard(id, view, { compass }) + commentary(id, view, { compass });
        assert.doesNotMatch(html, /<img|onerror=|<script/i, id);
      }
      assert.doesNotMatch(JSON.stringify(quizFor(id, view)), /<img|onerror=|<script/i);
      for (const guess of [5, 'even', 'top-left']) {
        assert.doesNotMatch(JSON.stringify(judgeQuiz(id, view, guess)), /<img|onerror=|<script/i);
      }
    }
    assert.match(renderCard('odds', view), /&lt;img/);
  }
});

test('security: compact shares bound arrays, string lengths, and SVG indices', () => {
  const s = structuredClone(DEMO_SHARE);
  s.hm = ['4x'.repeat(800), -1, -1e12, 1e12, 1, 999];
  s.k.h = Array(100).fill('Infinity');
  s.t[3] = 'NaN';
  s.m = s.p = s.val = Array(40).fill(['x'.repeat(1_000), 2, 3, 4, 'name']);
  s.e.r = Array(100).fill([12, 4]);
  s.e.n = Array(40).fill('series');
  const { share, view } = importJson(s);
  assert.equal(view.totals.models_used, 0);
  assert.deepEqual(view.peak_chaos.hourly_prompts_local, Array(24).fill(0));
  assert.deepEqual([view.models.length, view.providers.length, share.val.length, view.eras.series.length, view.eras.months.length], [8, 8, 20, 8, 12]);
  assert.ok(view.providers[0].label.length < 1_000);
  assert.match(share.hm[0], /^[0-4]{0,366}$/);
  assert.deepEqual(share.hm.slice(1), [0, 0, 365, 1, 365]);
  assert.ok(renderCard('peak', view).length < 100_000);
});

test('security: enforce import limits before allocating files and while inflating entries', async () => {
  await assert.rejects(importFile({ size: 100 * 1024 * 1024 + 1 }), /100 MB/);
  assert.throws(() => extractReplyJson(' '.repeat(200_001)), /200,000/);
  assert.equal(extractReplyJson('{'.repeat(100_000)), null);
  assert.equal(extractReplyJson('Reply: {unfinished {"result":{"estimated_messages":10}}').estimated_messages, 10);
  const zip = makeZip([{ name: 'conversations.json', data: '[]' }]);
  const [entry] = await listZip(zip);
  await assert.rejects(readZipText(zip, { ...entry, size: 1 }), /size limit/);
  await assert.rejects(readZipText(zip, entry, 1), /text limit/);
  const split = makeZip([
    { name: 'conversations.json', data: '[]' },
    { name: 'conversations-1.json', data: '[]', declaredSize: 150 * 1024 * 1024 },
  ]);
  await assert.rejects(importFile(split), /text limit/);
});

test('security: viewer checks Host, ambiguous paths and symlinks before serving', async () => {
  const root = join(home, 'viewer-test');
  mkdirSync(root);
  writeFileSync(join(root, 'index.html'), 'test viewer');
  symlinkSync(join(home, '.claude'), join(root, 'link'), 'dir');
  symlinkSync(join(home, '.claude', 'history.jsonl'), join(root, 'linked.txt'));
  const server = await serveViewer({ root });
  const status = (path, host) => new Promise((resolve, reject) => {
    const req = httpGet({ hostname: '127.0.0.1', port: server.port, path, headers: { Host: host } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
  });
  try {
    for (const host of ['example.test', 'localhost', '127.0.0.1:0']) assert.equal(await status('/', host), 403);
    for (const host of [`localhost:${server.port}`, `127.0.0.1:${server.port}`]) {
      assert.equal(await status('/', host), 200);
      for (const path of ['/linked.txt', '/link/history.jsonl', '/%00', '/%5Cindex.html', '/\\index.html']) {
        assert.equal(await status(path, host), 404);
      }
    }
  } finally {
    await server.close();
  }
});

// ----------------------------------------------------------------------------- community matrix (opt-in)
const MATRIX_ORIGIN = /^https:\/\/llm-wrapped-matrix\.[a-z0-9-]+\.workers\.dev$/;
const SUBMIT_KEYS = ['year', 'handle', 'source', 'client_id', 'command', 'scale', 'loyalty', 'spend_usd', 'tokens_m', 'prompts', 'swears', 'please_count', 'impatient_count', 'night_pct', 'subagents', 'models_tried', 'survival_pct', 'top_provider'];
const CLIENT = 'a'.repeat(32);
/** The Worker's own validator, when the worker/ folder is present: the client and server agree on the wire. */
async function workerValidate() {
  const file = join(ROOT, 'worker/src/validate.js');
  return existsSync(file) ? (await import(new URL('../worker/src/validate.js', import.meta.url))).validateSubmission : null;
}
/** A community dot as the API returns it. */
function dot(id, { x = 0, y = 0, source = 'cli', ...rest } = {}) {
  const c = { x, y, archetype: 'Hands-Off Boss' };
  return { id, handle: null, source, command: c, scale: { ...c, archetype: 'Compute Goblin' }, loyalty: { ...c, archetype: 'SOTA Chaser' }, spend_usd: 0, tokens_m: 0, prompts: 100, swears: 0, please_count: 0, impatient_count: 0, night_pct: 0, subagents: 0, models_tried: 1, survival_pct: 50, top_provider: 'Claude', ...rest };
}

test('matrix: buildSubmission maps a CLI deck, a chat export and a memory estimate onto the exact submit body', async () => {
  const validate = await workerValidate();
  // CLI logs
  const cliView = web.unpackShare(cli.packShare(payload, { handle: '@afloresep' }));
  const a = matrix.buildSubmission(cliView, { clientId: CLIENT });
  assert.deepEqual(Object.keys(a), SUBMIT_KEYS, 'exactly the documented fields, in order');
  assert.equal(matrix.detectSource(cliView), 'cli');
  assert.equal(a.source, 'cli');
  assert.equal(a.year, 2026);
  assert.equal(a.handle, '@afloresep');
  assert.equal(a.client_id, CLIENT);
  assert.deepEqual(a.command, { x: cliView.compass.command.x, y: cliView.compass.command.y, archetype: cliView.compass.command.archetype });
  assert.deepEqual([a.scale.x, a.scale.y, a.scale.archetype], [cliView.compass.vibe.x, cliView.compass.vibe.y, cliView.compass.vibe.archetype], 'scale on the wire is the vibe compass');
  assert.deepEqual([a.loyalty.x, a.loyalty.y, a.loyalty.archetype], [cliView.compass.stack.x, cliView.compass.stack.y, cliView.compass.stack.archetype], 'loyalty on the wire is the stack compass');
  assert.equal(a.spend_usd, Math.round(cliView.totals.est_api_cost_usd));
  assert.equal(a.tokens_m, Math.round(cliView.totals.total_tokens / 1e4) / 100);
  assert.equal(a.prompts, cliView.talk?.prompts_audited || cliView.totals.human_prompts);
  assert.equal(a.swears, cliView.swear_jar?.total_occurrences ?? 0);
  assert.equal(a.night_pct, cliView.peak_chaos.night_owl_pct_22_06);
  assert.equal(a.subagents, cliView.totals.subagents_spawned);
  assert.equal(a.models_tried, cliView.totals.models_used);
  assert.equal(a.survival_pct, cliView.survival_odds.odds_pct);
  assert.ok(matrix.PROVIDERS.includes(a.top_provider));
  for (const key of SUBMIT_KEYS.filter((k) => !['handle', 'source', 'client_id', 'command', 'scale', 'loyalty', 'top_provider'].includes(k))) assert.equal(typeof a[key], 'number', key);
  // nothing private rides along: no project names, prompts, top commands or model names
  const wire = JSON.stringify(a);
  assert.ok(new TextEncoder().encode(wire).length < 600, `a small record (${wire.length} bytes)`);
  for (const p of cliView.projects ?? []) assert.ok(!wire.includes(p.project), 'no project names');
  for (const m of cliView.models) assert.ok(!wire.includes(m.display_name), 'no model names');
  if (cliView.reflexes?.top_command) assert.ok(!wire.includes(`"${cliView.reflexes.top_command.phrase}"`), 'no prompt text');
  // anonymous, and handles the Matrix would refuse, go out without a handle
  assert.equal(matrix.buildSubmission(cliView, { anonymous: true, clientId: CLIENT }).handle, null);
  assert.equal(matrix.buildSubmission(cliView, { handle: 'sam', clientId: CLIENT }).handle, '@sam');
  for (const bad of ['a.b', 'dash-ed', 'admin', '<b>x</b>', 'x'.repeat(31)]) assert.equal(matrix.buildSubmission(cliView, { handle: bad, clientId: CLIENT }).handle, null, bad);
  assert.equal(matrix.matrixHandle('@ok_name'), '@ok_name');
  assert.equal(matrix.matrixHandle('a.b'), undefined, 'refused, so the dialog can say so');
  assert.equal(matrix.matrixHandle(''), null);

  // a ChatGPT export: no token bill, counted messages
  const exp = importJson(chatgptExport()).view;
  const b = matrix.buildSubmission(exp, { clientId: CLIENT });
  assert.deepEqual(Object.keys(b), SUBMIT_KEYS);
  assert.equal(b.source, 'export');
  assert.equal(b.spend_usd, 0);
  assert.equal(b.tokens_m, 0);
  assert.ok(b.prompts > 0, 'prompts come from the export');
  assert.equal(b.top_provider, 'ChatGPT');

  // the phone path: an estimate from chat memory
  const mem = parsePromptReply(fenced(REPLY), { now: NOW, handle: 'sam' }).view;
  const c = matrix.buildSubmission(mem, { clientId: CLIENT });
  assert.equal(c.source, 'memory');
  assert.equal(c.handle, '@sam');
  assert.equal(c.night_pct, 34);
  assert.equal(c.swears, 17);
  assert.equal(c.top_provider, 'ChatGPT');
  assert.equal(c.command.archetype, 'Hands-Off Boss');

  // the shapes named in the API brief are recognised too
  assert.equal(matrix.detectSource({ webExport: { memoryEstimate: true } }), 'memory');
  assert.equal(matrix.detectSource({ webExport: {} }), 'export');
  assert.equal(matrix.detectSource({}), 'cli');
  for (const [label, want] of [['Claude', 'Claude'], ['Codex', 'Codex'], ['Gemini', 'Gemini'], ['OpenCode', 'OpenCode'], ['Antigravity', 'Antigravity'], ['ChatGPT', 'ChatGPT'], ['T3 Code', 'Other'], [null, 'Other']]) assert.equal(matrix.normalizeProvider(label), want);

  // a tampered archetype is replaced by the quadrant's own name, so the Worker never sees free text
  const odd = structuredClone(cliView);
  odd.compass.command = { x: 4, y: 4, archetype: '<script>' };
  assert.equal(matrix.buildSubmission(odd, { clientId: CLIENT }).command.archetype, COMPASSES.command.quadrants['top-right']);
  // the archetype always matches the rounded (x, y) actually sent, as the Worker derives it
  odd.compass.command = { x: -0.04, y: 4, archetype: 'Hands-Off Boss' };
  const edge = matrix.buildSubmission(odd, { clientId: CLIENT }).command;
  assert.deepEqual(edge, { x: 0, y: 4, archetype: 'Backseat Driver' }, '-0.04 rounds to 0, which is the right-hand side');
  assert.ok(!Object.is(edge.x, -0), 'no -0 on the wire');
  if (validate) {
    const v = validate(matrix.buildSubmission(odd, { clientId: CLIENT }));
    assert.equal(v.value.command_archetype, edge.archetype, 'client and Worker agree on the quadrant');
  }
  assert.throws(() => matrix.buildSubmission(null, { clientId: CLIENT }), /load your own cards/);

  if (validate) {
    for (const [label, body] of [['cli', a], ['export', b], ['memory', c], ['demo', matrix.buildSubmission(web.unpackShare(DEMO_SHARE), { clientId: CLIENT })]]) {
      const r = validate(body);
      assert.ok(r.ok, `${label}: the Worker accepts it (${r.errors?.join('; ')})`);
    }
  }
});

test('matrix: percentiles come from the real dots, leave your own dot out, and wait for three', () => {
  const pts = matrix.sanitizeMatrix({ points: [
    dot('p1', { x: -5, y: -5, swears: 0, spend_usd: 10, please_count: 1, impatient_count: 9 }),
    dot('p2', { x: 0, y: 2, swears: 1, spend_usd: 20, please_count: 2, impatient_count: 8 }),
    dot('p3', { x: 5, y: 6, swears: 5, spend_usd: 30, please_count: 3, impatient_count: 7 }),
    dot('p4', { x: 8, y: 9, swears: 9, spend_usd: 40, please_count: 9, impatient_count: 1 }),
  ] }).points;
  const mine = { id: 'me', command: { x: 6, y: -6 }, scale: { x: 0, y: 0 }, loyalty: { x: 0, y: 0 }, prompts: 100, swears: 6, please_count: 5, impatient_count: 5, spend_usd: 35 };
  const pc = matrix.computePercentiles(mine, pts, 'command');
  assert.equal(pc.n, 4);
  assert.equal(pc.enough, true);
  const by = Object.fromEntries(pc.items.map((it) => [it.key, it]));
  assert.deepEqual([by.x.pct, by.x.label], [75, 'Further toward Micromanager than'], '3 of 4 sit further left');
  assert.deepEqual([by.y.pct, by.y.label], [100, 'Further toward Polite than'], 'everyone else sits higher: told from the polite side');
  assert.deepEqual([by.swear.pct, by.swear.label], [75, 'Swearier than']);
  assert.deepEqual([by.polite.pct, by.polite.label], [75, 'More polite than'], 'ratio 1 beats 0.11, 0.25 and 0.43');
  assert.deepEqual([by.spend.pct, by.spend.label], [75, 'Bigger compute bill than']);
  assert.ok(pc.lines.includes('Swearier than 75% of plotted devs'));
  // the same compass, read through the Worker's name for it
  assert.deepEqual(matrix.computePercentiles(mine, pts, 'scale'), matrix.computePercentiles(mine, pts, 'vibe'));
  assert.match(matrix.computePercentiles(mine, pts, 'vibe').items[0].label, /^Further toward (?:Shipper|Nerd) than$/);
  // your own plotted dot never counts against you
  const plotted = matrix.computePercentiles({ ...pts[3], id: 'p4' }, pts, 'command');
  assert.equal(plotted.n, 3);
  // small N: no numbers at all, so three people cannot be told apart
  for (const few of [[], pts.slice(0, 1), pts.slice(0, 2)]) {
    const r = matrix.computePercentiles(mine, few, 'command');
    assert.equal(r.enough, false);
    assert.deepEqual(r.lines, []);
    assert.deepEqual(r.items, []);
  }
  assert.equal(matrix.computePercentiles(null, pts, 'command').enough, false);
  // no spend (a chat export) means no spend line, rather than a fake "leaner than 100%"
  assert.ok(!matrix.computePercentiles({ ...mine, spend_usd: 0 }, pts, 'command').items.some((it) => it.key === 'spend'));

  // leaderboards follow the Worker's rules: active users only for rates, ties broken by the raw count
  const boards = matrix.computeLeaderboards(pts);
  assert.deepEqual(boards.sweariest.map((r) => r.id), ['p4', 'p3', 'p2']);
  assert.deepEqual(boards.most_polite.map((r) => r.id), ['p4', 'p3', 'p2', 'p1']);
  assert.deepEqual(boards.biggest_whales.map((r) => [r.rank, r.id, r.metric]), [[1, 'p4', '$40'], [2, 'p3', '$30'], [3, 'p2', '$20'], [4, 'p1', '$10']]);
  assert.equal(boards.sweariest[0].metric, '9 per 100 prompts');
  assert.equal(boards.sweariest[0].who, 'Anonymous');
  assert.equal(boards.sweariest[0].source, 'CLI');
  assert.deepEqual(boards.delegation, []);
  assert.deepEqual(Object.keys(boards), matrix.BOARDS.map((b) => b.key));
  // source filter: CLI logs, or chat exports and memory estimates together
  const mixed = [dot('a'), dot('b', { source: 'export' }), dot('c', { source: 'memory' })];
  assert.deepEqual(matrix.filterPoints(mixed, 'cli').map((p) => p.id), ['a']);
  assert.deepEqual(matrix.filterPoints(mixed, 'chat').map((p) => p.id), ['b', 'c']);
  assert.equal(matrix.filterPoints(mixed, 'all').length, 3);
});

test('matrix: the plot and the share card escape every string and draw the community and your dot', () => {
  const evil = '<img src=x onerror=alert(1)>"\'&';
  // straight from the API: bad ids are dropped, numbers clamped, strings allowlisted
  const data = matrix.sanitizeMatrix({
    year: 2026, total: 7, counts_by_source: { cli: 4, export: 2, memory: 1 },
    medians: { command_x: 1.5, command_y: null, evil: 'x', 'bad key': 3 },
    points: [
      dot('ok-1', { x: -4, y: 3, handle: '@dev_one', swears: 4 }),
      dot('ok-2', { x: 2, y: -1, source: 'export' }),
      dot('ok-3', { x: 99, y: -99, source: 'memory', top_provider: evil, spend_usd: -5 }),
      dot('ok-4', { x: 1, y: 1, handle: evil }),
      dot(evil, { x: 0, y: 0 }),
      { ...dot('ok-5'), source: evil, command: { x: 'NaN', y: Infinity, archetype: evil } },
      null, 'junk',
    ],
  });
  assert.deepEqual(data.points.map((p) => p.id), ['ok-1', 'ok-2', 'ok-3', 'ok-4', 'ok-5']);
  assert.equal(data.total, 7);
  assert.deepEqual(data.medians, { command_x: 1.5 }, 'missing medians stay missing, never 0');
  const p3 = data.points[2];
  assert.deepEqual([p3.command.x, p3.command.y, p3.top_provider, p3.spend_usd], [10, -10, 'Other', 0]);
  assert.equal(data.points[3].handle, null, 'a handle that is not a handle is dropped');
  assert.equal(data.points[4].source, 'cli');
  assert.equal(data.points[4].command.x, 0);
  assert.equal(data.points[0].swear_per_100, 4);
  assert.deepEqual(matrix.describePoint(data.points[0]), { who: '@dev_one', handle: '@dev_one', initials: 'DO', quadrant: 0, archetype: 'Hands-Off Boss', tokens: '0', spend: '$0', swears: '4', subagents: '0' });
  assert.ok(!('source' in matrix.describePoint(data.points[1])), 'the inspector never splits people by data source');

  // the SVG itself, fed unsanitised strings on purpose
  const raw = [dot('a"><script>alert(1)</script>', { x: -3, y: 2 }), dot('b', { x: 4, y: -6, source: 'export' }), dot('c', { x: 7, y: 7, source: 'memory' }), dot('me-1', { x: 0, y: 0 })];
  const mine = { id: 'me-1', handle: evil, command: { x: 5, y: 5, archetype: 'Backseat Driver' }, scale: { x: -2, y: 8, archetype: 'Compute Goblin' }, loyalty: { x: 9, y: -9, archetype: 'One-Stack Indie' } };
  for (const theme of ['light', 'dark']) {
    for (const compassKey of ['command', 'vibe', 'stack', 'scale', 'loyalty']) {
      const svg = matrix.renderMatrixSvg({ points: raw, mine, compassKey, theme });
      assert.match(svg, /^<svg class="mx-svg" xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 560 560"/);
      assert.doesNotMatch(svg, /<script|<img/i, `${theme} ${compassKey}: nothing executable`);
      assert.ok(svg.includes('>&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;</text>'), 'your handle is printed as text');
      for (const [, value] of svg.matchAll(/="([^"]*)"/g)) assert.doesNotMatch(value, /[<>]/, 'no raw markup inside an attribute');
      const dots = [...svg.matchAll(/<circle [^>]*data-point-id="([^"]*)"[^>]*>/g)];
      assert.equal(dots.length, 3, 'three community dots; your plotted dot is drawn once, as yours');
      assert.equal(dots.filter(([tag]) => tag.includes('fill-opacity=".74"')).length, 3, 'every community dot is the same solid ink, whatever its source');
      assert.doesNotMatch(svg, /data-source=/, 'no source split on the map');
      assert.match(svg, /<g class="mx-you" data-point-id="me-1">[\s\S]*r="10" fill="none" stroke="#(?:B8422B|DF7862)"/, 'your dot: accent with a ring');
      const { app } = matrix.compassKeys(compassKey);
      for (const name of Object.values(COMPASSES[app].quadrants)) assert.ok(svg.includes(`>${name}<`), `${app}: corner ${name}`);
      for (const label of Object.values(COMPASSES[app].labels)) assert.ok(svg.includes(`>${label.replace(/&/g, '&amp;')}<`), `${app}: axis ${label}`);
      assert.match(svg, /stroke-dasharray="3 4"/, 'median lines');
      assert.match(svg, theme === 'dark' ? /fill="#18191C"/ : /fill="#F6F4EE"/);
    }
  }
  // no dots, no you: still a clean empty compass
  const empty = matrix.renderMatrixSvg({});
  assert.doesNotMatch(empty, /data-point-id|mx-you|median|undefined|NaN/);
  // the hover lookup finds the dot under the pointer, in SVG units
  const f = matrix.plotFrame(560, 560);
  assert.equal(matrix.nearestPoint(raw, 'command', f.px(4), f.py(-6))?.id, 'b');
  assert.equal(matrix.nearestPoint(raw, 'command', 3, 3), null);

  // the share card: 540 x 540 CSS px, exported at 2x as 1080 x 1080
  const pc = matrix.computePercentiles(mine, raw, 'command');
  for (const theme of ['light', 'dark']) {
    const html = matrix.renderMatrixCardHtml({ points: raw, mine, compassKey: 'command', theme, total: 42, percentiles: pc });
    assert.match(html, new RegExp(`^<article class="aw-card mx-card ${theme}"`));
    assert.match(html, /\.aw-card\.mx-card\{width:540px;height:540px/);
    assert.match(html, /<h2>2026 Community Matrix<\/h2>/);
    assert.match(html, /<p class="sub">Command × Workflow · 42 real devs plotted<\/p>/, 'no data-source label in the subline');
    assert.match(html, /<i class="k-dot"><\/i>Community<\/span>/);
    assert.doesNotMatch(html, /CLI logs|Chat exports|k-cli|k-chat/);
    assert.match(html, /<code>wrapped\.afloresep\.com<\/code>/);
    assert.match(html, /Further toward (?:Micromanager|Vibe Coder) than<\/span><b>\d+%<\/b>/);
    assert.doesNotMatch(html, /<script|<img/i);
    for (const [re, what] of BANNED) assert.doesNotMatch(html.replace(/<svg[\s\S]*<\/svg>/, ''), re, `matrix card: ${what}`);
  }
  const lonely = matrix.renderMatrixCardHtml({ points: [], total: 1 });
  assert.match(lonely, /1 real dev plotted/);
  assert.match(lonely, /Community/);
  assert.doesNotMatch(lonely, /CLI logs|Chat exports/);
  assert.match(lonely, /by @afloresep<\/span><\/footer>/);
});

test('matrix: the network is opt-in and injectable; the browser id lives in localStorage and survives private mode', async () => {
  // nothing on import, nothing while rendering: a fresh copy of the module with a fetch that fails the test
  const realFetch = globalThis.fetch;
  let stray = 0;
  globalThis.fetch = () => { stray++; throw new Error('no network expected'); };
  try {
    const fresh = await import(new URL(`../web/src/matrix.js?fresh=${Date.now()}`, import.meta.url));
    const view = web.unpackShare(DEMO_SHARE);
    const body = fresh.buildSubmission(view, { clientId: CLIENT });
    fresh.renderMatrixCardHtml({ points: [dot('x')], mine: body, percentiles: fresh.computePercentiles(body, [dot('x')]) });
    for (const { id } of CARDS) renderCard(id, view);
    await assert.rejects(fresh.fetchMatrix(), (e) => e.code === 'unconfigured' || MATRIX_API !== '', 'switched off: refuses before any request');
    if (!MATRIX_API) assert.equal(fresh.isMatrixConfigured(), false);
  } finally {
    globalThis.fetch = realFetch;
  }
  if (!MATRIX_API) assert.equal(stray, 0, 'no request while the API is unset');

  // an injected fetch sees exactly the documented calls
  const calls = [];
  const mock = (reply, status = 200) => async (url, init) => {
    calls.push({ url, ...init, body: init.body && JSON.parse(init.body) });
    return new Response(JSON.stringify(reply), { status, headers: { 'content-type': 'application/json' } });
  };
  const base = 'https://matrix.example.test/';
  const got = await matrix.fetchMatrix({ apiBase: base, source: 'cli', fetch: mock({ year: 2026, total: 1, counts_by_source: { cli: 1 }, points: [dot('z', { handle: '@zed' })], leaderboards: {}, medians: {} }) });
  assert.equal(calls[0].url, 'https://matrix.example.test/api/matrix?year=2026&source=cli');
  assert.deepEqual([calls[0].method, calls[0].credentials, calls[0].referrerPolicy, calls[0].mode], ['GET', 'omit', 'no-referrer', 'cors']);
  assert.equal(got.points[0].handle, '@zed');
  assert.deepEqual(got.counts_by_source, { cli: 1, export: 0, memory: 0 });
  await matrix.fetchMatrix({ apiBase: base, source: 'everything', fetch: mock({}) });
  assert.match(calls[1].url, /source=all$/, 'unknown filters fall back to all');

  const payload = matrix.buildSubmission(web.unpackShare(DEMO_SHARE), { clientId: CLIENT });
  const sent = await matrix.submitMatrix({ apiBase: base, payload, fetch: mock({ ok: true, id: 'abc_123', updated: false }) });
  assert.deepEqual(sent, { ok: true, id: 'abc_123', updated: false });
  assert.equal(calls[2].url, 'https://matrix.example.test/api/submit');
  assert.equal(calls[2].method, 'POST');
  assert.equal(calls[2].headers['content-type'], 'application/json');
  assert.deepEqual(calls[2].body, payload, 'the body is the inspected payload, byte for byte');
  const gone = await matrix.deleteMatrix({ apiBase: base, clientId: CLIENT, fetch: mock({ ok: true, deleted: true }) });
  assert.deepEqual(gone, { ok: true, deleted: true });
  assert.deepEqual([calls[3].method, calls[3].body], ['DELETE', { client_id: CLIENT }]);

  // failures become calm sentences, never raw server text
  await assert.rejects(matrix.fetchMatrix({ apiBase: '', fetch: mock({}) }), { code: 'unconfigured' });
  await assert.rejects(matrix.fetchMatrix({ apiBase: 'http://evil.example', fetch: mock({}) }), { code: 'bad-base' });
  await assert.rejects(matrix.fetchMatrix({ apiBase: 'javascript:alert(1)', fetch: mock({}) }), { code: 'bad-base' });
  await assert.rejects(matrix.submitMatrix({ apiBase: base, payload, fetch: mock({ ok: false, error: 'rate_limited' }, 429) }), { code: 'rate_limited', message: /Wait a few minutes/ });
  await assert.rejects(matrix.submitMatrix({ apiBase: base, payload, fetch: mock({ ok: false, error: '<b>pwned</b>' }, 400) }), (e) => !/pwned/.test(e.message));
  await assert.rejects(matrix.submitMatrix({ apiBase: base, payload, fetch: async () => { throw new TypeError('Failed to fetch'); } }), { code: 'network' });
  await assert.rejects(matrix.submitMatrix({ apiBase: base, payload: { ...payload, client_id: 'short' }, fetch: mock({}) }), { code: 'bad-payload' });
  await assert.rejects(matrix.submitMatrix({ apiBase: base, payload, fetch: mock({ ok: true, id: '<x>' }) }), /did not confirm/);
  await assert.rejects(matrix.deleteMatrix({ apiBase: base, clientId: 'nope', fetch: mock({}) }), { code: 'bad-payload' });
  assert.equal(calls.length, 7, 'refused calls never reach the injected fetch');
  assert.ok(calls.every((c) => c.url.startsWith('https://matrix.example.test/api/')));
  // `deleted` is a boolean: only an exact `true` counts (a number or string never coerces to it)
  for (const [reply, want] of [[{ ok: true, deleted: true }, true], [{ ok: true, deleted: false }, false], [{ ok: true, deleted: 1 }, false], [{ ok: true, deleted: 'true' }, false], [{ ok: true }, false]]) {
    assert.deepEqual(await matrix.deleteMatrix({ apiBase: base, clientId: CLIENT, fetch: mock(reply) }), { ok: true, deleted: want }, JSON.stringify(reply));
  }
  assert.equal(matrix.removeFromMatrix, matrix.deleteMatrix);
  // the chat filter is its own request
  await matrix.fetchMatrix({ apiBase: base, source: 'chat', fetch: mock({}) });
  assert.match(calls.at(-1).url, /source=chat$/);

  // the browser id: 32 hex characters, kept in localStorage, and a remembered dot
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) } });
  try {
    const id = matrix.getClientId();
    assert.match(id, /^[0-9a-f]{32}$/);
    assert.equal(store.get('llm-wrapped-matrix-id'), id);
    assert.equal(matrix.getClientId(), id, 'stable');
    assert.equal(matrix.hasSubmitted(), false);
    matrix.setSubmitted('dot_42');
    assert.equal(store.get('llm-wrapped-matrix-sub'), 'dot_42');
    assert.equal(matrix.hasSubmitted(), true);
    matrix.setSubmitted('<bad>');
    assert.equal(matrix.hasSubmitted(), false, 'only ids that look like ids are kept');
    matrix.setSubmitted(null);
    assert.equal(store.has('llm-wrapped-matrix-sub'), false);
    // Safari private mode: storage throws, the id still works for this tab
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
    const fresh = await import(new URL(`../web/src/matrix.js?private=${Date.now()}`, import.meta.url));
    const temp = fresh.getClientId();
    assert.match(temp, /^[0-9a-f]{32}$/);
    assert.equal(fresh.getClientId(), temp);
    fresh.setSubmitted('dot_1');
    assert.equal(fresh.hasSubmitted(), true);
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had);
    else delete globalThis.localStorage;
  }
});

test('matrix: responses are read under a strict byte budget before JSON.parse', async () => {
  const enc = new TextEncoder();
  const streamOf = (chunks) => new ReadableStream({ pull(c) { const next = chunks.shift(); if (next === undefined) c.close(); else c.enqueue(enc.encode(next)); } });
  // under budget: parsed
  assert.deepEqual(await matrix.readJsonLimited(new Response('{"a":1}'), 100), { a: 1 });
  // a stream that keeps going is cut off at the budget and cancelled
  let cancelled = false;
  let pulled = 0;
  const endless = new ReadableStream({ pull(c) { pulled++; c.enqueue(enc.encode('x'.repeat(1000))); }, cancel() { cancelled = true; } });
  await assert.rejects(matrix.readJsonLimited(new Response(endless), 5000), { code: 'too-large' });
  assert.ok(cancelled, 'the reader is cancelled');
  assert.ok(pulled <= 7, `stopped reading after the budget (${pulled} chunks)`);
  // a declared Content-Length over the budget is refused before reading
  await assert.rejects(matrix.readJsonLimited(new Response('{}', { headers: { 'content-length': '999999' } }), 100), { code: 'too-large' });
  // the exact limit passes, one byte more does not
  const exact = `"${'y'.repeat(98)}"`;
  assert.equal((await matrix.readJsonLimited(new Response(streamOf([exact.slice(0, 50), exact.slice(50)])), 100)).length, 98);
  await assert.rejects(matrix.readJsonLimited(new Response(`"${'y'.repeat(99)}"`), 100), { code: 'too-large' });
  await assert.rejects(matrix.readJsonLimited(new Response('{not json'), 100), SyntaxError);
  assert.equal(matrix.MATRIX_MAX_BYTES, 1_500_000);
  assert.equal(matrix.SMALL_MAX_BYTES, 16_384);

  // wired into every call: 1.5 MB for the Matrix, 16 KB for submit, delete and any error body
  const base = 'https://matrix.example.test';
  const reply = (body, status = 200) => async () => new Response(body, { status });
  const huge = JSON.stringify({ year: 2026, points: [], pad: 'z'.repeat(1_500_001) });
  await assert.rejects(matrix.fetchMatrix({ apiBase: base, fetch: reply(huge) }), { code: 'too-large' });
  const fine = JSON.stringify({ year: 2026, total: 0, points: [], pad: 'z'.repeat(1_000_000) });
  assert.equal((await matrix.fetchMatrix({ apiBase: base, fetch: reply(fine) })).year, 2026, 'a big but in-budget Matrix still loads');
  const payload = matrix.buildSubmission(web.unpackShare(DEMO_SHARE), { clientId: CLIENT });
  await assert.rejects(matrix.submitMatrix({ apiBase: base, payload, fetch: reply(JSON.stringify({ ok: true, id: 'abc', pad: 'z'.repeat(17_000) })) }), { code: 'too-large' });
  await assert.rejects(matrix.deleteMatrix({ apiBase: base, clientId: CLIENT, fetch: reply(JSON.stringify({ ok: true, deleted: true, pad: 'z'.repeat(17_000) })) }), { code: 'too-large' });
  await assert.rejects(matrix.fetchMatrix({ apiBase: base, fetch: reply(JSON.stringify({ ok: false, error: 'x', pad: 'z'.repeat(17_000) }), 500) }), { code: 'too-large' }, 'error bodies get the small budget');
  await assert.rejects(matrix.fetchMatrix({ apiBase: base, fetch: reply('[1,2,3]') }), { code: 'http' }, 'a non-object body is not data');
});

test('matrix: the sanitizer reads only known medians, string ids and the five server leaderboards', () => {
  const raw = JSON.parse(`{
    "year": 2026, "source": "chat", "total": 9000, "sampled": true,
    "medians": { "__proto__": { "polluted": 1 }, "constructor": 3, "command_x": 1.5, "spend_usd": 12, "scale_y": "4", "toString": 1, "valueOf": 2, "politeness_ratio": 0.5 },
    "points": [ { "id": 123 }, { "id": ["p"] }, { "id": { "toString": "x" } } ],
    "leaderboards": { "sweariest": [], "evil_board": [ { "id": "zz" } ], "__proto__": [] }
  }`);
  raw.points.push(dot('ok_1', { handle: '@one' }));
  raw.leaderboards.sweariest = [
    dot('old_king', { handle: '@old_king', prompts: 100, swears: 90 }),
    dot('<bad>', { handle: '@bad' }),
    { ...dot('num'), id: 42 },
    ...Array.from({ length: 12 }, (_, i) => dot(`s${i}`, { swears: 10 - (i % 10) })),
  ];
  raw.leaderboards.biggest_whales = [dot('whale', { spend_usd: 99999, tokens_m: 5, handle: '<img src=x>' })];
  const out = matrix.sanitizeMatrix(raw);
  assert.deepEqual(Object.keys(out.medians).sort(), ['command_x', 'politeness_ratio', 'spend_usd']);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(out.medians), Object.prototype);
  assert.deepEqual(out.points.map((p) => p.id), ['ok_1'], 'ids must be primitive strings');
  assert.equal(out.total, 9000);
  assert.equal(out.sampled, true);
  assert.equal(out.source, 'chat');
  assert.deepEqual(Object.keys(out.leaderboards), matrix.BOARDS.map((b) => b.key), 'only the six known boards');
  assert.deepEqual(Object.keys(out.boardPoints), matrix.BOARDS.map((b) => b.key));
  assert.deepEqual(out.boardPoints.sweariest.map((p) => p.id), out.leaderboards.sweariest.map((r) => r.id), 'the same rows, as cleaned points');
  assert.equal(out.boardPoints.biggest_whales[0].handle, null, 'a hostile handle is dropped by the sanitizer');
  const sw = out.leaderboards.sweariest;
  assert.equal(sw.length, 8, 'at most ten entries are read; the two bad ones among them are dropped');
  assert.deepEqual(sw[0], { rank: 1, id: 'old_king', who: '@old_king', source: 'CLI', metric: '90 per 100 prompts', secondary: '90 swears' });
  assert.ok(!sw.some((r) => r.id === '<bad>' || r.id === 'num'));
  assert.deepEqual(sw.map((r) => r.rank), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(matrix.sanitizeMatrix({ leaderboards: { sweariest: Array.from({ length: 30 }, (_, i) => dot(`k${i}`, { swears: 5 })) } }).leaderboards.sweariest.length, 10);
  assert.deepEqual(out.leaderboards.biggest_whales, [{ rank: 1, id: 'whale', who: 'Anonymous', source: 'CLI', metric: '$99,999', secondary: '5.0M tokens' }]);
  assert.deepEqual(out.leaderboards.night_owls, []);
  assert.equal(matrix.sanitizeMatrix({ points: [] }).leaderboards, null, 'no boards sent: the page ranks its dots itself');
  assert.equal(matrix.sanitizeMatrix({ points: [] }).boardPoints, null);
  assert.equal(matrix.sanitizeMatrix({ sampled: 'yes' }).sampled, false);
  assert.equal(matrix.sanitizeMatrixPayload, matrix.sanitizeMatrix);
});

test('matrix: the inspector masks the browser key; visibility and storage are remembered per browser', async () => {
  const payload = matrix.buildSubmission(web.unpackShare(DEMO_SHARE), { clientId: CLIENT });
  const shown = matrix.inspectorJson(payload);
  assert.ok(!shown.includes(CLIENT), 'the private key never appears');
  assert.deepEqual(JSON.parse(shown), { ...payload, client_id: '<private token on this device, stored hashed>' });
  assert.equal(payload.client_id, CLIENT, 'the real body is untouched');
  assert.deepEqual(Object.keys(JSON.parse(shown)), Object.keys(payload), 'same fields, same order');

  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) } });
  try {
    assert.equal(matrix.getAnonPreference(), false, 'shows the handle by default');
    matrix.setAnonPreference(true);
    assert.equal(store.get('llm-wrapped-matrix-anon'), 'true');
    assert.equal(matrix.getAnonPreference(), true);
    matrix.setAnonPreference(false);
    assert.equal(matrix.getAnonPreference(), false);
    assert.equal(matrix.canPersistClientId(), true);
    assert.ok(![...store.keys()].some((k) => k.endsWith('-probe')), 'the probe cleans up');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
    assert.equal(matrix.canPersistClientId(), false, 'private mode: the dialog warns that closing the tab loses removal');
    matrix.setAnonPreference(true);
    assert.equal(matrix.getAnonPreference(), true, 'kept for this tab');
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had);
    else delete globalThis.localStorage;
  }
});

// ----------------------------------------------------------------------------- the page itself, in a tiny fake DOM
/** A stand-in element: records what main.js writes and lets the test fire its listeners. */
function fakeElement(tag = 'div') {
  const node = {
    tagName: String(tag).toUpperCase(), hidden: false, disabled: false, checked: false, value: '', textContent: '', innerHTML: '', className: '', type: '', title: '', content: '',
    dataset: {}, style: { setProperty() {} }, attrs: {}, children: [], listeners: {}, isConnected: true,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    clientWidth: 560, clientHeight: 560, offsetWidth: 0, offsetHeight: 0,
    // markup written through innerHTML stands in as one child (the landing page mounts its peek cards this way)
    get firstElementChild() { return this.innerHTML ? (this.markupChild ??= fakeElement()) : null; },
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
    fire(type, event = {}) { return Promise.all((this.listeners[type] ?? []).map((fn) => fn({ target: this, currentTarget: this, preventDefault() {}, ...event }))); },
    setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; }, removeAttribute(k) { delete this.attrs[k]; },
    toggleAttribute(k, on) { if (on) this.attrs[k] = ''; else delete this.attrs[k]; },
    replaceChildren(...c) { this.children = c; }, append(...c) { this.children.push(...c); }, appendChild(c) { this.children.push(c); return c; },
    querySelector: () => fakeElement(), querySelectorAll: () => [], closest: () => null,
    focus() {}, animate() {}, remove() {}, click() { return this.fire('click'); },
    getBoundingClientRect: () => ({ width: 0, height: 0, left: 0, top: 0 }),
  };
  return node;
}
const allText = (n) => [n.textContent, ...(n.children ?? []).map(allText)].join(' ');

let harnessId = 0;
/**
 * Boots web/src/main.js in its own module graph, against a fake DOM, a fake Matrix API origin and
 * a recording fetch. Returns the element lookup, the recorded API calls and the localStorage map.
 */
async function bootPage(hash, { store = new Map(), api } = {}) {
  const { registerHooks } = await import('node:module');
  const id = `h${++harnessId}`;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const r = next(specifier, context);
      if (context.parentURL?.includes(`harness=${id}`) && r.url.includes('/web/src/') && !r.url.includes('harness=')) return { ...r, url: `${r.url}?harness=${id}` };
      return r;
    },
    load(url, context, next) {
      if (url.includes('/web/src/matrix-config.js?harness=')) return { format: 'module', source: "export const MATRIX_API = 'https://matrix.example.test';", shortCircuit: true };
      return next(url, context);
    },
  });
  const els = new Map();
  const $ = (elId) => { if (!els.has(elId)) els.set(elId, fakeElement()); return els.get(elId); };
  const calls = [];
  const saved = {};
  const set = (k, v) => { saved[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v }); };
  const loc = { hash, pathname: '/', search: '', origin: 'https://wrapped.afloresep.com' };
  const realTimeout = globalThis.setTimeout;
  set('document', {
    getElementById: $, createElement: (t) => fakeElement(t), head: { appendChild() {} }, body: fakeElement('body'),
    documentElement: fakeElement('html'), fonts: { load: async () => {} }, querySelector: () => fakeElement('meta'), querySelectorAll: () => [],
    addEventListener() {}, activeElement: null, title: '', execCommand() {},
  });
  set('window', globalThis);
  set('location', loc);
  set('history', { replaceState(_s, _t, url) { loc.hash = url; }, pushState() {} });
  set('matchMedia', () => ({ matches: true, addEventListener() {} }));
  set('requestAnimationFrame', (f) => realTimeout(f, 0));
  set('cancelAnimationFrame', () => {});
  set('ResizeObserver', class { observe() {} });
  set('CSS', { escape: (v) => v });
  set('getComputedStyle', () => ({}));
  set('scrollTo', () => {});
  set('addEventListener', () => {});
  set('setTimeout', (f, ms, ...a) => { const t = realTimeout(f, ms, ...a); t.unref?.(); return t; });
  set('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) });
  set('fetch', async (url, init = {}) => {
    if (!String(url).startsWith('https://matrix.example.test')) return new Response('', { status: 404 }); // fonts etc.
    const call = { url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const [status, body] = await api(call);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
  try {
    await import(new URL(`../web/src/main.js?harness=${id}`, import.meta.url).href);
  } catch (e) {
    restore();
    throw e;
  }
  function restore() {
    hooks.deregister();
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  }
  const settle = () => new Promise((r) => realTimeout(r, 25));
  // a click inside the Matrix view on a button carrying data-* (the view listens on the section)
  const clickIn = (data) => $('matrix').fire('click', { target: { closest: (sel) => (Object.keys(data).some((k) => sel.includes(`data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`)) ? { dataset: data } : null) } });
  return { $, calls, store, restore, settle, clickIn };
}

test('page: landing on #matrix loads once; server boards, sampling note, finding a handle on the map and removal all work', async (t) => {
  if (typeof (await import('node:module')).registerHooks !== 'function') return t.skip('module.registerHooks needs Node >= 22.15');
  const sample = [1, 2, 3, 4, 5].map((i) => dot(`p${i}`, { x: i - 3, y: 3 - i, swears: i, spend_usd: i * 10, handle: `@dev${i}` }));
  const king = dot('old_king', { handle: '@old_king', prompts: 100, swears: 90 });
  const chatKing = dot('chat_king', { handle: '@chat_king', source: 'export', prompts: 100, swears: 70 });
  const data = {
    all: { year: 2026, source: 'all', total: 9000, sampled: true, counts_by_source: { cli: 8000, export: 900, memory: 100 }, points: sample, medians: {}, leaderboards: { sweariest: [king], most_polite: [], biggest_whales: [], night_owls: [], delegation: [] } },
    chat: { year: 2026, source: 'chat', total: 1000, sampled: false, counts_by_source: { cli: 8000, export: 900, memory: 100 }, points: [chatKing], medians: {}, leaderboards: { sweariest: [chatKing], most_polite: [], biggest_whales: [], night_owls: [], delegation: [] } },
  };
  const deletes = [];
  let release = null;
  const api = async (call) => {
    if (call.method === 'GET') return [200, data[new URL(call.url).searchParams.get('source')] ?? data.all];
    if (call.method === 'DELETE') {
      const next = deletes.shift();
      if (next === 'hold') await new Promise((r) => { release = r; });
      return next === 'fail' ? [500, { ok: false, error: 'internal_error' }] : [200, { ok: true, deleted: next === 'yes' }];
    }
    return [200, { ok: true, id: 'p1', updated: true }];
  };
  const store = new Map([['llm-wrapped-matrix-sub', 'p1']]);
  const page = await bootPage('#matrix', { store, api });
  const { $, calls, settle, clickIn } = page;
  try {
    // 1) straight onto #matrix: loads immediately without an extra Load click
    await settle();
    assert.deepEqual(calls.map((c) => [c.method, c.url]), [['GET', 'https://matrix.example.test/api/matrix?year=2026&source=all']]);
    assert.equal($('matrix-load-row').hidden, true);
    assert.equal($('matrix-count').textContent, '9,000 devs plotted', 'one clean count, no split by data source');
    assert.equal(allText($('board-rows')).trim(), '', 'Matrix-only load renders no hidden Leaderboard rows or avatars');
    // the directory beside the plot: everyone, ranked by tokens, plus the server's top rows past the scatter cap
    const listIds = () => $('mx-list').children.map((li) => li.children[0].dataset.mxPick);
    assert.deepEqual(listIds(), ['p5', 'p4', 'p3', 'p2', 'p1', 'old_king'], 'nobody logged tokens here, so the bigger bill ranks first');
    assert.match($('mx-list-note').textContent, /^Community builders, ranked by tokens/);
    assert.equal($('matrix-where-title').textContent, 'Where you land', 'your plotted dot gets percentiles before anything is selected');
    assert.equal($('matrix-readout').hidden, true, 'nothing selected yet');
    await clickIn({ mxTab: 'leaderboard' });
    assert.equal(allText($('board-rows')).trim(), '', 'Tokens is the default board, and nobody here logged tokens');
    await clickIn({ board: 'sweariest' });
    assert.match(allText($('board-rows')), /@old_king .*90 .*90 per 100/, 'server leaderboard rendered');
    assert.ok(!sample.some((p) => p.id === 'old_king'), 'that winner is past the scatter cap');
    assert.match(allText($('matrix-where-list')), /Based on the latest 2,500 plotted devs/, 'sampled footnote');

    // 3) find @handle on the map, with no deck loaded: typing a partial handle filters, a full one selects
    await clickIn({ mxTab: 'matrix' });
    $('mx-find').value = 'dev';
    await $('mx-find').fire('input');
    assert.deepEqual(listIds().sort(), ['p1', 'p2', 'p3', 'p4', 'p5']);
    assert.equal($('mx-list-note').textContent, '5 handles match dev');
    assert.equal($('matrix-readout').hidden, true, 'a partial handle selects nobody');
    $('mx-find').value = '@DEV3';
    await $('mx-find').fire('input');
    const svg = () => $('matrix-plot-box').innerHTML;
    assert.match(svg(), /<g class="mx-sel" data-point-id="p3">[\s\S]*?r="10" fill="none" stroke="#(?:B8422B|DF7862)"[\s\S]*?>@dev3<\/text>/, 'the exact match is highlighted in terracotta with a ring and its name');
    assert.equal((svg().match(/data-point-id="p3"/g) ?? []).length, 1, 'drawn once, as the selection');
    assert.equal($('matrix-readout').hidden, false);
    assert.equal(allText($('mx-r-who')).trim(), '@dev3');
    assert.deepEqual(walk($('mx-r-who')).filter((n) => n.tagName === 'A').map((n) => [n.href, n.target, n.rel]), [['https://x.com/dev3', '_blank', 'noopener noreferrer']]);
    assert.equal($('mx-r-arch').textContent, 'Hands-Off Boss');
    assert.deepEqual(['mx-r-tokens', 'mx-r-spend', 'mx-r-swear', 'mx-r-subs'].map((id) => $(id).textContent), ['0', '$30', '3', '0']);
    assert.deepEqual(walk($('mx-r-av')).filter((n) => n.tagName === 'IMG').map((n) => [n.src, n.referrerPolicy]), [['https://unavatar.io/x/dev3?fallback=false', 'no-referrer']]);
    assert.equal($('matrix-where-title').textContent, 'Where @dev3 lands');
    assert.match(allText($('matrix-where-list')), /Further toward .* than .*%.*@dev3, against 4 other plotted devs/);
    assert.equal($('mx-list').children.length, 1);
    assert.equal($('mx-list').children[0].children[0].className, 'mx-item on', 'the selected row is marked in the list');
    // Enter picks the first match; clicking any row selects it
    $('mx-find').value = 'dev';
    await $('mx-find').fire('input');
    await $('mx-find').fire('keydown', { key: 'Enter' });
    assert.match(svg(), /<g class="mx-sel" data-point-id="p5">/, 'Enter takes the top match');
    await clickIn({ mxPick: 'p4' });
    assert.match(svg(), /<g class="mx-sel" data-point-id="p4">/);
    assert.equal($('matrix-where-title').textContent, 'Where @dev4 lands');
    // a server top row past the scatter cap can still be found and is pinned onto the map
    $('mx-find').value = 'old_king';
    await $('mx-find').fire('input');
    assert.match(svg(), /<g class="mx-sel" data-point-id="old_king">[\s\S]*?>@old_king<\/text>/);
    assert.equal(allText($('mx-r-who')).trim(), '@old_king');
    // your own plotted dot reads as yours
    $('mx-find').value = '@dev1';
    await $('mx-find').fire('input');
    assert.equal($('matrix-where-title').textContent, 'Where you land');
    assert.doesNotMatch(svg(), /class="mx-sel"/, 'your dot is drawn once, as yours');
    $('mx-find').value = 'nobody_here';
    await $('mx-find').fire('input');
    assert.equal($('mx-list').children.length, 0);
    assert.equal($('mx-list-note').textContent, 'No handle on the map matches nobody_here.');
    $('mx-find').value = '';
    await $('mx-find').fire('input');
    await settle();
    assert.equal(calls.length, 1, 'finding, picking and selecting are served from memory');

    // 4) no deck loaded, yet "Remove my dot" is offered because this browser plotted one
    await $('matrix-plot').click();
    assert.equal($('matrix-dialog').hidden, false);
    assert.equal($('mxd-real').hidden, true, 'no deck: the plotting form stays closed');
    assert.equal($('mxd-remove-row').hidden, false, 'removal is always available');
    // a failed DELETE keeps the local state, so the person can retry
    deletes.push('fail');
    await $('mxd-remove').click();
    assert.equal(store.get('llm-wrapped-matrix-sub'), 'p1', 'not forgotten after a failure');
    assert.equal($('mxd-error').hidden, false);
    // double-clicks and overlapping writes share one lock: one DELETE
    deletes.push('hold');
    const first = $('mxd-remove').click();
    await settle();
    const second = $('mxd-remove').click();
    await settle();
    assert.equal(calls.filter((c) => c.method === 'DELETE').length, 2, 'the second click waited on the lock');
    assert.equal($('mxd-remove').disabled, true);
    assert.equal($('mxd-submit').disabled, true, 'the submit button is locked too');
    release();
    await Promise.all([first, second]);
    await settle();
    assert.equal(store.has('llm-wrapped-matrix-sub'), false, 'forgotten once the server answered');
    assert.match($('toast').innerHTML, /^No saved dot was found on the Matrix\.$/, 'deleted:false has its own message');
    assert.equal($('mxd-remove').disabled, false);
    assert.equal(calls.at(-1).method, 'GET', 'the Matrix reloads after removal');
  } finally {
    page.restore();
  }

  // a deck opened with &view=matrix and the demo with &view=matrix: still zero requests on load
  const store2 = new Map([['llm-wrapped-matrix-sub', 'p1']]);
  deletes.push('yes');
  const demo = await bootPage('#demo&view=matrix', { store: store2, api });
  try {
    await demo.settle();
    assert.equal(demo.$('matrix-load-row').hidden, true);
    await demo.$('matrix-plot').click();
    assert.equal(demo.$('mxd-demo').hidden, false, 'the demo cannot be plotted');
    assert.equal(demo.$('mxd-remove-row').hidden, false, 'but your earlier dot can be removed');
    await demo.$('mxd-remove').click();
    await demo.settle();
    assert.match(demo.$('toast').innerHTML, /^Removed your dot from the Community Matrix\.$/);
    assert.equal(store2.has('llm-wrapped-matrix-sub'), false);
  } finally {
    demo.restore();
  }
});

test('page: a real deck restores the anonymous choice, masks the browser key and remembers the new choice', async (t) => {
  if (typeof (await import('node:module')).registerHooks !== 'function') return t.skip('module.registerHooks needs Node >= 22.15');
  const enc = await web.encodeHash(cli.packShare(payload, { handle: '@afloresep' }));
  const posts = [];
  const api = async (call) => {
    if (call.method === 'POST') { posts.push(call.body); return [200, { ok: true, id: 'p9', updated: true }]; }
    return [200, { year: 2026, total: 0, points: [], medians: {}, leaderboards: null }];
  };
  const store = new Map([['llm-wrapped-matrix-sub', 'p1'], ['llm-wrapped-matrix-anon', 'true']]);
  const page = await bootPage(`#d=${enc}&view=matrix`, { store, api });
  const { $, calls, settle } = page;
  try {
    await settle();
    assert.equal(calls.length, 1, 'initial #d=...&view=matrix loads immediately');
    await $('matrix-plot').click();
    assert.equal($('mxd-real').hidden, false);
    assert.equal($('mxd-anon').checked, true, 'an anonymous dot reopens anonymous');
    assert.equal($('mxd-handle').disabled, true);
    assert.equal($('mxd-anon-note').hidden, false, 'going (or staying) anonymous warns about copies');
    assert.equal($('mxd-remove-row').hidden, false);
    assert.equal($('mxd-ephemeral').hidden, true, 'storage works: no private-mode warning');
    const clientId = store.get('llm-wrapped-matrix-id');
    assert.match(clientId, /^[0-9a-f]{32}$/);
    const shown = $('mxd-json').textContent;
    assert.ok(!shown.includes(clientId), 'the inspector never shows the key');
    assert.match(shown, /"client_id": "<private token on this device, stored hashed>"/);
    assert.match(shown, /"handle": null/);
    const sentBytes = /Inspect the exact (\d+) bytes sent/.exec($('mxd-size').textContent)[1];
    // submit as-is: anonymous, with the real key on the wire
    await $('matrix-form').fire('submit');
    await settle();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].handle, null, 'updating an anonymous dot never reveals the deck handle');
    assert.equal(posts[0].client_id, clientId);
    assert.equal(String(new TextEncoder().encode(JSON.stringify(posts[0])).length), sentBytes, 'the byte count is the real body');
    assert.equal(store.get('llm-wrapped-matrix-anon'), 'true');
    // reopen, show the handle this time: the choice is saved on submit
    await $('matrix-plot').click();
    $('mxd-anon').checked = false;
    await $('matrix-form').fire('input');
    assert.equal($('mxd-anon-note').hidden, true);
    await $('matrix-form').fire('submit');
    await settle();
    assert.equal(posts[1].handle, '@afloresep');
    assert.equal(store.get('llm-wrapped-matrix-anon'), 'false');
  } finally {
    page.restore();
  }
});

test('viewer: the Community Matrix is wired in, opt-in, and the CSP stays strict', () => {
  const web_ = join(ROOT, 'web');
  const page = readFileSync(join(web_, 'index.html'), 'utf8');
  const headers = readFileSync(join(web_, '_headers'), 'utf8');
  const main = readFileSync(join(web_, 'src/main.js'), 'utf8');
  const mx = readFileSync(join(web_, 'src/matrix.js'), 'utf8');
  // the API origin: unset, or the one Worker, and then allowed by connect-src in both policies
  assert.ok(MATRIX_API === '' || MATRIX_ORIGIN.test(MATRIX_API), `MATRIX_API is empty or the Worker origin, got ${MATRIX_API}`);
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(page)[1];
  const connect = /(?:^|; )connect-src ([^;]+)/.exec(policy)[1].trim().split(/\s+/);
  assert.deepEqual(connect, MATRIX_API ? ["'self'", MATRIX_API] : ["'self'"], 'connect-src is the page plus, at most, the Matrix API');
  // images: the page, data/blob URLs for exports, and unavatar.io for opt-in Leaderboard X avatars
  const img = /(?:^|; )img-src ([^;]+)/.exec(policy)[1].trim().split(/\s+/);
  assert.deepEqual(img, ["'self'", 'data:', 'blob:', 'https://unavatar.io']);
  assert.match(policy, /(?:^|; )script-src 'self'(?:;|$)/);
  assert.ok(headers.includes(`Content-Security-Policy: ${policy}; frame-ancestors 'none'`));
  // no inline script, no way to point the page at another API from the URL
  assert.ok([...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].every(([, attrs, body]) => attrs.includes('src=') && !body.trim()));
  for (const code of [main, mx]) assert.doesNotMatch(code, /[?&]api=|get\('api'\)|apiBase:\s*(?:params|location|new URLSearchParams)/);
  // matrix.js only ever talks to <base>/api/matrix and <base>/api/submit
  assert.deepEqual([...mx.matchAll(/`\$\{baseOf\(apiBase\)\}(\/api\/[a-z]+)/g)].map((m) => m[1]), ['/api/matrix', '/api/submit', '/api/submit']);
  assert.doesNotMatch(mx, /XMLHttpRequest|sendBeacon|WebSocket\(|innerHTML|document\./, 'matrix.js is pure: strings in, strings out');
  // main.js: one place fetches, and it runs only from the Matrix view or a Plot button
  assert.equal(main.match(/\bfetchMatrix\(/g).length, 1);
  assert.match(main, /async function loadMatrix\([^)]*\) \{\n {2}if \(!isMatrixConfigured\(MATRIX_API\)\)/, 'switched off: no request');
  const callers = main.split('\n').filter((l) => /\bloadMatrix\(/.test(l) && !/function loadMatrix/.test(l)).map((l) => l.trim());
  assert.deepEqual(callers, [
    "if (state.mode === 'matrix') loadMatrix();", // opening &view=matrix or &view=leaderboard
    'loadMatrix(); // explicit #leaderboard or #matrix route loads immediately; landing & cards stay 0-network',
    'loadMatrix();', // openMatrix(): the Matrix button, Plot me
    "if (state.mode === 'matrix') await loadMatrix({ force: true });", // after submitting
    "if (state.mode === 'matrix') await loadMatrix({ force: true });", // after removing
    "$('matrix-load').addEventListener('click', () => loadMatrix()); // the explicit ask after landing on #matrix",
  ]);
  assert.doesNotMatch(main, /mx\.source|data-mx-source|mxSource|SOURCE_FILTERS|filterPoints/, 'no source filter left in the page');
  assert.doesNotMatch(page, /id="(?:lb|matrix)-source"|Which data source|CLI logs|Chat exports|k-cli|k-chat/, 'no source pills or legend split in the markup');
  const boot = main.slice(main.indexOf('// ───────────────────────────── boot'));
  assert.doesNotMatch(boot, /Matrix\(|submitMatrix|deleteMatrix/, 'nothing about the Matrix runs at boot');
  assert.match(boot, /await route\(\{ initial: true \}\);/, 'the first route knows it is the page load');
  // API strings reach the page as text only
  const renderMx = main.slice(main.indexOf('function renderMatrix()'), main.indexOf('async function downloadMatrix'));
  assert.equal([...renderMx.matchAll(/innerHTML/g)].length, 1, 'the one innerHTML is the escaped SVG');
  assert.match(renderMx, /box\.innerHTML = renderMatrixSvg\(/);
  assert.match(renderMx, /\.textContent = d\.who/);
  assert.match(renderMx, /const href = xProfileUrl\(d\.handle\);/, 'the inspector links only through the validating helper');
  assert.match(renderMx, /a\.rel = 'noopener noreferrer';/);
  assert.match(renderMx, /\$\('mx-r-av'\)\.replaceChildren\(lbAvatar\(d\)\)/, 'the inspector avatar goes through the same validated helper');
  assert.doesNotMatch(renderMx, /insertAdjacentHTML|outerHTML|document\.write/);
  // the Leaderboard table: createElement and textContent, and one innerHTML for the numbers-only glyph
  const renderLb = main.slice(main.indexOf('// ── the Leaderboard table ──'), main.indexOf('// ── the opt-in dialog ──'));
  assert.deepEqual([...renderLb.matchAll(/[\w.]+\.innerHTML = [^;]+/g)].map((m) => m[0]), ['open.innerHTML = renderMiniCompassSvg(r.point, state.theme)']);
  assert.doesNotMatch(renderLb, /insertAdjacentHTML|outerHTML|document\.write/);
  assert.match(renderLb, /const href = xProfileUrl\(r\.handle\);/, 'links only through the validating helper');
  assert.match(renderLb, /a\.rel = 'noopener noreferrer';/);
  assert.match(renderLb, /const src = avatarUrl\(r\.handle, MATRIX_API\);/, 'avatars only through the validating helper');
  assert.match(renderLb, /img\.referrerPolicy = 'no-referrer';/);
  assert.match(renderLb, /img\.addEventListener\('error', \(\) => \{ img\.hidden = true; avatarMiss\.add\(src\); \}\)/, 'a missing avatar falls back to the monogram');
  // the markup the view and the dialog need
  for (const id of ['open-matrix', 'matrix-open', 'plot-me', 'studio-plot', 'matrix', 'matrix-title', 'matrix-count', 'matrix-compass', 'matrix-plot', 'matrix-png', 'matrix-plot-box', 'matrix-inspect', 'matrix-where', 'board-tabs', 'board-rows', 'matrix-dialog', 'mxd-handle', 'mxd-anon', 'mxd-json', 'mxd-submit', 'mxd-remove', 'nav-wrapped', 'nav-leaderboard', 'nav-matrix', 'mx-tab-leaderboard', 'mx-tab-matrix', 'lb-pane', 'mx-pane', 'lb-search', 'lb-more', 'lb-col-metric', 'mx-find', 'mx-list', 'mx-list-note', 'matrix-where-title', 'mx-r-av', 'mx-r-tokens', 'mx-r-spend', 'mx-r-swear', 'mx-r-subs']) assert.match(page, new RegExp(`id="${id}"`), `index.html has #${id}`);
  assert.match(page, /<button class="btn" type="button" id="open-matrix">2026 Leaderboard &amp; Matrix<\/button>/);
  assert.match(page, /<button class="btn quiet" type="button" id="matrix-open">Leaderboard<\/button>/);
  assert.match(page, /<h1 id="matrix-title">2026 Leaderboard<\/h1>/);
  assert.match(page, /<button class="btn primary" type="button" id="matrix-plot" data-plot>\+ Plot my stats<\/button>/);
  assert.match(page, /placeholder="Search @handle\.\.\."/);
  // the Matrix finder sits at the top of the right column, above the card, the percentiles and the directory
  const side = /<aside class="mx-side"[\s\S]*?<\/aside>/.exec(page)[0];
  assert.match(side, /^<aside class="mx-side"[^>]*>\s*<label class="mx-find">\s*<span class="vh">[^<]+<\/span>\s*<input id="mx-find" type="search"[^>]*placeholder="Find yourself or @handle on the map\.\.\."/);
  const at = (id) => side.indexOf(`id="${id}"`);
  assert.ok(at('mx-find') < at('matrix-inspect') && at('matrix-inspect') < at('matrix-where') && at('matrix-where') < at('mx-list'), 'find, card, percentiles, directory');
  for (const label of ['Tokens', 'Spend', 'Swears', 'Subagents']) assert.match(side, new RegExp(`<dt>${label}</dt>`));
  assert.match(side, /<p class="mx-legend fine" aria-hidden="true"><span><i class="k-dot"><\/i>Community<\/span><span><i class="k-you"><\/i>Selected \/ You<\/span><\/p>/);
  // the section tabs: Wrapped, Leaderboard, Matrix on the landing masthead and on the community bar
  const masthead = /<header class="masthead">[\s\S]*?<\/header>/.exec(page)[0];
  assert.match(masthead, /<nav class="tabs" aria-label="Sections">\s*<a class="tab" href="\.\/" id="nav-wrapped" aria-current="page">Wrapped<\/a>\s*<button class="tab" type="button" id="nav-leaderboard">Leaderboard<\/button>\s*<button class="tab" type="button" id="nav-matrix">Matrix<\/button>\s*<\/nav>/);
  assert.ok(masthead.indexOf('class="tabs"') < masthead.indexOf('@afloresep on X'), 'tabs sit before the X, GitHub and theme icons');
  const bar = /<header class="topbar matrix-bar">[\s\S]*?<\/header>/.exec(page)[0];
  assert.match(bar, /id="matrix-back"[^>]*>Wrapped<\/button>\s*<button class="tab" type="button" id="mx-tab-leaderboard" data-mx-tab="leaderboard" aria-current="page">Leaderboard<\/button>\s*<button class="tab" type="button" id="mx-tab-matrix" data-mx-tab="matrix">Matrix<\/button>/);
  assert.match(page, /<section class="lb" id="lb-pane"[^>]*>/);
  assert.match(page, /<section class="mx-pane" id="mx-pane"[^>]* hidden>/, 'the Leaderboard is the first tab');
  assert.match(page, />Plot me on the Matrix</);
  assert.match(page, /Stay anonymous \(plot my dot without a handle\)/);
  assert.match(page, /<summary id="mxd-size">Inspect the exact bytes sent<\/summary>/);
  assert.match(page, /<button class="btn primary" type="button" id="matrix-load">Retry<\/button>/);
  assert.doesNotMatch(page, /Self-reported summary stats/);
  assert.match(page, /id="mxd-anon-note" hidden>[^<]*Previously published data may already have been copied\.<\/p>/);
  assert.match(page, /id="mxd-ephemeral" hidden>[^<]*close this tab[^<]*remove/);
  // "Remove my dot" lives outside the deck-only block, so it is offered with no deck or the demo open
  const real = page.slice(page.indexOf('<div id="mxd-real">'), page.indexOf('id="mxd-remove-row"'));
  assert.doesNotMatch(real, /id="mxd-remove"/);
  assert.match(page, /<div class="row" id="mxd-remove-row" hidden>\s*<button class="btn quiet" type="button" id="mxd-remove">Remove my dot<\/button>/);
  // one lock for every Matrix write; the inspector masks the browser key
  assert.equal((main.match(/withMatrixLock\(\$\('mxd-(?:submit|remove)'\)/g) ?? []).length, 2);
  assert.match(main, /\$\('mxd-json'\)\.textContent = inspectorJson\(payload\)/);
  assert.doesNotMatch(main, /\$\('mxd-json'\)\.textContent = JSON\.stringify/);
  assert.match(page, /id="matrix-dialog" role="dialog" aria-modal="true" aria-labelledby="mxd-title" hidden/);
  assert.match(page, /<section class="matrix" id="matrix"[^>]* hidden>/, 'the view starts hidden');
  for (const label of ['Sweariest', 'Most Polite', 'Compute Whales', '3 AM Owls', 'Delegation']) assert.ok(matrix.BOARDS.some((b) => b.label === label), label);
  assert.deepEqual(matrix.BOARDS.map((b) => b.tab), ['Tokens', 'Spend', 'Swears', 'Polite', 'Subagents', '3 AM Owls'], 'six sort tabs, Tokens first');
  assert.equal(matrix.BOARDS[0].key, 'tokens');
  assert.equal(matrix.SOURCE_FILTERS, undefined, 'the source filter is gone from the page');
  // copy rules hold in the new markup, styles and strings
  const css = readFileSync(join(web_, 'styles.css'), 'utf8');
  for (const [re, what] of BANNED.slice(0, 3)) {
    assert.doesNotMatch(page.replace(/<script[\s\S]*?<\/script>/g, ''), re, `index.html: ${what}`);
    assert.doesNotMatch(mx, re, `matrix.js: ${what}`);
  }
  assert.doesNotMatch(css + page, /eyebrow|kicker|text-transform:\s*uppercase/i);
  assert.doesNotMatch(main + css, /—/, 'no em dash in the page code either');
  // every number in the table lines up
  // the right column matches the plot height on a desktop, and stacks with a scrolling directory on a phone
  assert.match(css, /\.mx-side\{[^}]*height:0;min-height:100%\}/);
  assert.match(css, /\.mx-list\{[^}]*overflow-y:auto/);
  assert.match(css, /@media \(max-width:860px\)\{[\s\S]*?\.mx-side\{height:auto;min-height:0\}[\s\S]*?\.mx-list\{max-height:/);
  assert.match(css, /@media \(max-width:560px\)\{[\s\S]*?\.matrix-bar \.links\{order:1;margin-left:auto\}/);
  for (const sel of ['.lb-rank', '.lb-stat', '.lb-foot']) assert.match(css, new RegExp(`\\${sel}\\{[^}]*tabular-nums`), `${sel} uses tabular-nums`);
  // the phone layout drops the two gauges, keeps rank, builder, metric and compass
  assert.match(css, /@media \(max-width:680px\)\{[\s\S]*?\.lb-cols,\.lb-row\{grid-template-columns:30px minmax\(0,1fr\) auto 36px;[\s\S]*?\.lb-row \.lb-gauge\{display:none\}/);
  assert.match(css, /--gold:#C6973B; --silver:#8B93A1; --bronze:#B86B43;/);
  // every custom property the stylesheet reads without a fallback is defined (the save sheet once used --surface / --line)
  const defined = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  const used = new Set([...css.matchAll(/var\((--[a-z0-9-]+)\s*\)/g)].map((m) => m[1]));
  for (const v of used) assert.ok(defined.has(v), `styles.css uses undefined ${v}`);
  assert.match(css, /\.save-sheet-box \{[^}]*background: var\(--paper\);[^}]*border: 1px solid var\(--hair\);/);
  // routing: #matrix with no deck, and &view=matrix with one
  assert.match(main, /raw === 'matrix' \|\| raw\.startsWith\('matrix&'\)/);
  assert.match(main, /\['studio', 'matrix'\]\.includes\(params\.get\('view'\)\)/);
  assert.match(main, /'&view=matrix'/);
  assert.match(main, /raw === 'leaderboard' \|\| raw\.startsWith\('leaderboard&'\)/);
  assert.match(main, /'&view=leaderboard'/);
});

// ----------------------------------------------------------------------------- leaderboard v2
const walk = (n) => [n, ...(n.children ?? []).flatMap(walk)];

test('leaderboard: renderMiniCompassSvg draws four quadrants, a crosshair and the exact dot, from numbers only', () => {
  const svg = matrix.renderMiniCompassSvg({ command: { x: 4, y: -6, archetype: '<script>alert(1)</script>' } }, 'light');
  assert.match(svg, /^<svg class="lb-mini" xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 30 30" width="30" height="30" aria-hidden="true" focusable="false">/);
  assert.equal(svg.match(/<rect /g).length, 5, 'four quadrants and the frame');
  for (const fill of ['#F2CFC2', '#CEDBF0', '#CFE2D4', '#EFE0AE']) assert.ok(svg.includes(`fill="${fill}"`), fill);
  assert.match(svg, /<path d="M15,1v28M1,15h28"/, 'crosshair through the centre');
  // x = 4 sits 70% across, y = -6 sits 80% down the 28-unit square
  assert.match(svg, /<circle cx="20\.6" cy="23\.4" r="3" fill="#B8422B" stroke="#F6F4EE"/);
  assert.doesNotMatch(svg, /script|alert|archetype|undefined|NaN|—/, 'no strings reach the glyph');
  const dark = matrix.renderMiniCompassSvg({ command: { x: 4, y: -6 } }, 'dark');
  assert.match(dark, /fill="#DF7862" stroke="#18191C"/);
  for (const fill of ['#442E2B', '#2D333F', '#2C3733', '#3B382D']) assert.ok(dark.includes(`fill="${fill}"`), fill);
  // a bare {x, y}, the corners, another compass and a bigger size
  assert.match(matrix.renderMiniCompassSvg({ x: -10, y: 10 }), /<circle cx="1" cy="1"/);
  assert.match(matrix.renderMiniCompassSvg({ x: 10, y: -10 }), /<circle cx="29" cy="29"/);
  assert.match(matrix.renderMiniCompassSvg({ command: { x: 0, y: 0 }, scale: { x: 10, y: 10 } }, 'light', { compassKey: 'vibe' }), /<circle cx="29" cy="1"/);
  assert.match(matrix.renderMiniCompassSvg({ x: 0, y: 0 }, 'light', { size: 60 }), /viewBox="0 0 60 60" width="60" height="60"[\s\S]*<circle cx="30" cy="30" r="6"/);
  // hostile or missing input lands in the centre, never in the markup
  for (const bad of [{ command: { x: '"><img src=x onerror=alert(1)>', y: {} } }, { x: NaN, y: Infinity }, null, undefined, 'x', { command: null }]) {
    const out = matrix.renderMiniCompassSvg(bad, '"><b>');
    assert.match(out, /<circle cx="15" cy="15"/, JSON.stringify(bad));
    assert.doesNotMatch(out, /onerror|<img|<b>|NaN|undefined/);
  }
});

test('leaderboard: avatars and X links exist only for handles the Matrix accepts', () => {
  const base = 'https://matrix.example.test';
  assert.equal(matrix.avatarUrl('@old_king', base), 'https://unavatar.io/x/old_king?fallback=false');
  assert.equal(matrix.avatarUrl('sam', `${base}/`), 'https://unavatar.io/x/sam?fallback=false');
  assert.equal(matrix.avatarUrl('@dev'), MATRIX_API ? 'https://unavatar.io/x/dev?fallback=false' : null, 'uses unavatar.io when Leaderboard API is configured');
  assert.equal(matrix.xProfileUrl('@sam_99'), 'https://x.com/sam_99');
  const hostile = ['<img src=x onerror=alert(1)>', '@a.b', '@dash-ed', '@admin', '@Anonymous', 'javascript:alert(1)', '@../../etc', '@a/b', '@a?b=1', '@a#b', '@ spaced', null, undefined, '', '@', 'x'.repeat(31), 42, {}, ['@sam']];
  for (const bad of hostile) {
    assert.equal(matrix.avatarUrl(bad, base), null, `no avatar for ${String(bad)}`);
    assert.equal(matrix.xProfileUrl(bad), null, `no link for ${String(bad)}`);
  }
  for (const badBase of ['', 'javascript:alert(1)', 'http://evil.example', 'https://evil.example/path', 'data:text/html,x']) assert.equal(matrix.avatarUrl('@sam', badBase), null, badBase);
  assert.equal(matrix.initialsOf('@old_king'), 'OK');
  assert.equal(matrix.initialsOf('@sam'), 'SA');
  assert.equal(matrix.initialsOf('@a.b'), 'AB');
  assert.equal(matrix.initialsOf(null), '?');
  // a handle the share format keeps but the Matrix refuses is shown as text: no avatar, no link
  const pts = matrix.sanitizeMatrix({ points: [dot('t', { handle: '@dot.ted', tokens_m: 5 }), dot('g', { handle: '@good', tokens_m: 9 }), dot('x', { handle: '<img src=x>', tokens_m: 7 })] }).points;
  const rows = matrix.leaderboardRows({ points: pts }).rows;
  assert.deepEqual(rows.map((r) => [r.id, r.handle, r.who, r.initials]), [['g', '@good', '@good', 'GO'], ['x', null, 'Anonymous', '?'], ['t', null, '@dot.ted', 'DT']]);
  for (const r of rows) assert.equal(matrix.xProfileUrl(r.handle) === null, r.handle === null);
});

test('leaderboard: a banned handle is ranked last with a banned flag, even when the server ranks it first', () => {
  const pts = matrix.sanitizeMatrix({ points: [
    dot('cheat', { tokens_m: 500000, spend_usd: 500000, handle: '@TheVicPec' }),
    dot('a', { tokens_m: 10, handle: '@alpha' }),
    dot('b', { tokens_m: 20, handle: '@bravo' }),
  ] }).points;
  const res = matrix.leaderboardRows({ points: pts, boardPoints: { tokens: [pts[0]] } });
  assert.deepEqual(res.rows.map((r) => [r.rank, r.id, r.banned]), [[1, 'b', false], [2, 'a', false], [3, 'cheat', true]]);
});

test('leaderboard: tokens board sorts by tokens then spend, merges the server top rows, and search keeps ranks', () => {
  const pts = matrix.sanitizeMatrix({ points: [
    dot('a', { tokens_m: 100, spend_usd: 5, handle: '@alpha' }),
    dot('b', { tokens_m: 300, spend_usd: 1, handle: '@bravo', x: -4, y: 6 }),
    dot('c', { tokens_m: 100, spend_usd: 9, handle: '@charlie' }),
    dot('d', { tokens_m: 0, handle: '@delta' }),
    dot('e', { tokens_m: 168200, spend_usd: 57682, source: 'export', handle: '@echo_x' }),
    dot('f', { tokens_m: 50 }),
  ] }).points;
  const res = matrix.leaderboardRows({ points: pts });
  assert.equal(res.board, 'tokens', 'Tokens is the default board');
  assert.deepEqual(res.rows.map((r) => [r.rank, r.id]), [[1, 'e'], [2, 'b'], [3, 'c'], [4, 'a'], [5, 'f']], 'no tokens, no rank; ties go to the bigger bill');
  assert.deepEqual([res.ranked, res.total], [5, 5]);
  const top = res.rows[0];
  assert.deepEqual([top.primary, top.secondary, top.archetype, top.provider], ['168.2B', '$57,682', 'Hands-Off Boss', 'Claude']);
  assert.ok(!('sourceTag' in top), 'rows carry no CLI / Chat tag');
  assert.deepEqual([res.rows[1].boss, res.rows[1].micro, res.rows[1].quadrant], [6, -4, 0]);
  assert.equal(res.rows[1].bossTitle, 'Boss or Polite: Boss 6 of 10');
  assert.equal(res.rows[1].microTitle, 'Vibe or Micro: Vibe Coder 4 of 10');
  assert.equal(res.rows[4].who, 'Anonymous');
  // the other boards, formatted for the table
  const spend = matrix.leaderboardRows({ points: pts, board: 'biggest_whales' }).rows;
  assert.deepEqual([spend[0].id, spend[0].primary, spend[0].secondary], ['e', '$57,682', '168.2B tokens']);
  const one = (board, extra) => matrix.leaderboardRows({ points: matrix.sanitizeMatrix({ points: [dot('z', extra)] }).points, board }).rows[0];
  assert.deepEqual([one('sweariest', { prompts: 100, swears: 12 }).primary, one('sweariest', { prompts: 100, swears: 12 }).secondary], ['12', '12 per 100']);
  assert.deepEqual([one('most_polite', { please_count: 30, impatient_count: 5 }).primary, one('most_polite', { please_count: 30, impatient_count: 5 }).secondary], ['30 please', '6 : 1 polite']);
  assert.deepEqual([one('delegation', { subagents: 1388, prompts: 500 }).primary, one('delegation', { subagents: 1388, prompts: 500 }).secondary], ['1,388', '500 prompts']);
  assert.equal(one('night_owls', { night_pct: 24 }).primary, '24%');
  assert.equal(matrix.tokensShort(4.2), '4.2M');
  assert.equal(matrix.tokensShort(573), '573M');
  assert.equal(matrix.tokensShort(1_100_000), '1.1T');
  assert.equal(matrix.leaderboardRows({ points: pts, board: 'evil' }).board, 'tokens');
  assert.equal(matrix.leaderboardRows({ points: pts, board: '__proto__' }).board, 'tokens');
  // source filter
  assert.deepEqual(matrix.leaderboardRows({ points: pts, source: 'cli' }).rows.map((r) => r.id), ['b', 'c', 'a', 'f']);
  assert.deepEqual(matrix.leaderboardRows({ points: pts, source: 'chat' }).rows.map((r) => r.id), ['e']);
  // the server's own top rows (ranked over everyone) go on top, once, even when the dots are a sample
  const sampled = matrix.sanitizeMatrix({ sampled: true, points: pts, leaderboards: { tokens: [dot('king', { tokens_m: 999999, handle: '@king' }), dot('b', { tokens_m: 300, handle: '@bravo' })] } });
  const merged = matrix.leaderboardRows({ points: sampled.points, boardPoints: sampled.boardPoints });
  assert.deepEqual(merged.rows.map((r) => [r.rank, r.id]), [[1, 'king'], [2, 'b'], [3, 'e'], [4, 'c'], [5, 'a'], [6, 'f']]);
  // search filters by handle and keeps everyone's real rank
  assert.deepEqual(matrix.leaderboardRows({ points: pts, query: '@CHAR' }).rows.map((r) => [r.rank, r.id]), [[3, 'c']]);
  assert.deepEqual(matrix.leaderboardRows({ points: pts, query: '  echo' }).rows.map((r) => [r.rank, r.id]), [[1, 'e']]);
  assert.deepEqual(matrix.leaderboardRows({ points: pts, query: 'anon' }).rows.map((r) => r.id), ['f']);
  const none = matrix.leaderboardRows({ points: pts, query: 'zzz' });
  assert.deepEqual([none.rows.length, none.total, none.ranked], [0, 0, 5]);
  // fifty rows per page
  const many = matrix.sanitizeMatrix({ points: Array.from({ length: 120 }, (_, i) => dot(`m${i}`, { tokens_m: 1000 - i })) }).points;
  const page1 = matrix.leaderboardRows({ points: many });
  assert.deepEqual([page1.rows.length, page1.total, page1.rows.at(-1).rank], [50, 120, 50]);
  assert.equal(matrix.LEADERBOARD_PAGE, 50);
  assert.equal(matrix.leaderboardRows({ points: many, limit: 100 }).rows.length, 100);
  // gauges: percent of the track, filled from the centre
  assert.deepEqual(matrix.gauge(4), { at: 70, from: 50, width: 20 });
  assert.deepEqual(matrix.gauge(-10), { at: 0, from: 0, width: 50 });
  assert.deepEqual(matrix.gauge('x'), { at: 50, from: 50, width: 0 });
  // the computed boards include tokens too
  assert.deepEqual(matrix.computeLeaderboards(pts).tokens.map((r) => r.id), ['e', 'b', 'c', 'a', 'f']);
  assert.equal(matrix.computeLeaderboards(pts).tokens[0].metric, '168.20B tokens');
});

test('page: Leaderboard and Matrix tabs switch in place; landing, #leaderboard and &view=leaderboard stay at zero requests until asked', async (t) => {
  if (typeof (await import('node:module')).registerHooks !== 'function') return t.skip('module.registerHooks needs Node >= 22.15');
  const pts = [
    dot('p1', { handle: '@good_dev', tokens_m: 500, spend_usd: 200, x: 4, y: 6 }),
    dot('p2', { handle: '@dot.ted', tokens_m: 300, spend_usd: 900 }),
    dot('p3', { tokens_m: 100, source: 'export' }),
  ];
  const body = { year: 2026, source: 'all', total: 3, sampled: true, counts_by_source: { cli: 2, export: 1, memory: 0 }, points: pts, medians: {},
    leaderboards: { tokens: [dot('king', { handle: '<img src=x onerror=alert(1)>', tokens_m: 9000 })], biggest_whales: [], sweariest: [], most_polite: [], night_owls: [], delegation: [] } };
  const api = async () => [200, body];

  // 1) straight onto #leaderboard: loads immediately without an extra click
  const page = await bootPage('#leaderboard', { api });
  const { $, calls, settle, clickIn } = page;
  try {
    await settle();
    assert.deepEqual(calls.map((c) => [c.method, c.url]), [['GET', 'https://matrix.example.test/api/matrix?year=2026&source=all']]);
    assert.equal($('matrix-load-row').hidden, true);
    assert.equal($('matrix-title').textContent, '2026 Leaderboard');
    assert.equal($('lb-pane').hidden, false);
    assert.equal($('mx-pane').hidden, true);
    assert.equal($('mx-tab-leaderboard').getAttribute('aria-current'), 'page');
    assert.equal($('mx-tab-matrix').getAttribute('aria-current'), null);
    // tabs, sort tabs and search trigger no extra requests
    await clickIn({ mxTab: 'matrix' });
    assert.equal($('matrix-title').textContent, '2026 Community Matrix');
    assert.equal($('lb-pane').hidden, true);
    assert.equal($('mx-pane').hidden, false);
    assert.equal(location.hash, '#matrix');
    await clickIn({ mxTab: 'leaderboard' });
    assert.equal(location.hash, '#leaderboard');
    await clickIn({ board: 'sweariest' });
    $('lb-search').value = 'dev';
    await $('lb-search').fire('input');
    $('lb-search').value = '';
    await $('lb-search').fire('input');
    await clickIn({ board: 'tokens' });
    await settle();
    assert.equal(calls.length, 1, 'tabs, boards and search trigger no extra requests');
    assert.equal($('matrix-count').textContent, '3 devs ranked');
    const rows = $('board-rows').children;
    assert.deepEqual(rows.map((li) => li.dataset.lbId), ['king', 'p1', 'p2', 'p3'], 'server top row first, then the dots by tokens');
    assert.deepEqual(rows.map((li) => li.className), ['lb-row', 'lb-row', 'lb-row', 'lb-row']);
    assert.deepEqual(rows.map((li) => walk(li).find((n) => /^lb-rank/.test(n.className)).className), ['lb-rank m1', 'lb-rank m2', 'lb-rank m3', 'lb-rank']);
    assert.equal($('lb-col-metric').textContent, 'Tokens');
    assert.match(allText(rows[1]), /@good_dev .*Hands-Off Boss · Claude .*500M .*\$200/);
    assert.match(allText(rows[3]), /Anonymous .*Hands-Off Boss · Claude/);
    assert.ok(rows.every((li) => !/\b(?:CLI|Chat)\b/.test(allText(li)) && !walk(li).some((n) => n.className === 'lb-src')), 'no CLI / Chat pill on any row');
    // avatars and links: only the valid handle gets either, and the hostile one is plain "Anonymous"
    const nodes = walk($('board-rows'));
    const imgs = nodes.filter((n) => n.tagName === 'IMG');
    assert.deepEqual(imgs.map((n) => n.src), ['https://unavatar.io/x/good_dev?fallback=false']);
    assert.deepEqual([imgs[0].alt, imgs[0].loading, imgs[0].decoding, imgs[0].referrerPolicy, imgs[0].className], ['', 'lazy', 'async', 'no-referrer', 'lb-av-img']);
    await imgs[0].fire('error');
    assert.equal(imgs[0].hidden, true, 'a missing avatar hides, the monogram shows');
    await clickIn({ board: 'tokens' });
    assert.equal(walk($('board-rows')).filter((n) => n.tagName === 'IMG').length, 0, 'a failed avatar is not requested again on re-render');
    const links = nodes.filter((n) => n.tagName === 'A');
    assert.deepEqual(links.map((n) => [n.href, n.target, n.rel, n.textContent]), [['https://x.com/good_dev', '_blank', 'noopener noreferrer', '@good_dev']]);
    assert.match(allText(rows[2]), /@dot\.ted/, 'a handle the Matrix refuses is shown as text');
    assert.match(allText(rows[0]), /^\s*1\s+\?\s+Anonymous/, 'the hostile server handle was dropped');
    assert.ok(nodes.every((n) => !/onerror|<img/.test(`${n.textContent} ${n.innerHTML}`)), 'nothing hostile reaches the tree');
    const glyphs = nodes.filter((n) => n.className === 'lb-compass');
    assert.equal(glyphs.length, 4);
    assert.ok(glyphs.every((n) => n.innerHTML.startsWith('<svg class="lb-mini"') && n.type === 'button'));
    assert.equal(glyphs[1].getAttribute('aria-label'), 'Show @good_dev on the Matrix');
    const gauges = nodes.filter((n) => /^lb-gauge/.test(n.className));
    assert.equal(gauges.length, 8, 'a Boss and a Micro gauge per row');
    assert.equal(gauges[2].title, 'Boss or Polite: Boss 6 of 10');
    assert.equal(gauges[3].title, 'Vibe or Micro: Micromanager 4 of 10');
    assert.equal(gauges[2].children[1].style.left, '80%');
    assert.equal($('lb-note').textContent, '4 on this board · top rows ranked over everyone');
    // search: live, by handle, real rank kept
    $('lb-search').value = '@GOOD';
    await $('lb-search').fire('input');
    assert.deepEqual($('board-rows').children.map((li) => li.dataset.lbId), ['p1']);
    assert.equal(walk($('board-rows').children[0]).find((n) => /^lb-rank/.test(n.className)).textContent, '2');
    assert.equal($('lb-note').textContent, '1 of 4 on this board · top rows ranked over everyone');
    $('lb-search').value = 'nobody_here';
    await $('lb-search').fire('input');
    assert.equal($('board-empty').hidden, false);
    assert.equal($('board-empty').textContent, 'No handle on this board matches nobody_here.');
    $('lb-search').value = '';
    await $('lb-search').fire('input');
    // sort tabs
    await clickIn({ board: 'biggest_whales' });
    assert.equal($('lb-col-metric').textContent, 'Spend');
    assert.deepEqual($('board-rows').children.map((li) => li.dataset.lbId), ['p2', 'p1'], 'nobody else has a bill');
    assert.deepEqual($('board-tabs').children.map((b) => [b.textContent, b.getAttribute('aria-selected')]), [['Tokens', 'false'], ['Spend', 'true'], ['Swears', 'false'], ['Polite', 'false'], ['Subagents', 'false'], ['3 AM Owls', 'false']]);
    // a row opens that dot on the Matrix tab
    await clickIn({ lbId: 'p1' });
    assert.equal($('mx-pane').hidden, false);
    assert.equal($('matrix-title').textContent, '2026 Community Matrix');
    assert.equal(allText($('mx-r-who')).trim(), '@good_dev');
    assert.match($('matrix-plot-box').innerHTML, /<g class="mx-sel" data-point-id="p1">[\s\S]*?<circle [^>]*r="10" fill="none"[\s\S]*?>@good_dev<\/text>/, 'highlighted in terracotta, ringed and labelled on the map');
    assert.equal($('matrix-where-title').textContent, 'Where @good_dev lands');
    assert.match(allText($('matrix-where-list')), /Percentiles appear once three or more devs are plotted here\./, 'two other dots are too few to rank against');
    assert.equal($('matrix-count').textContent, '3 devs plotted');
    assert.equal(location.hash, '#matrix');
    await clickIn({ mxTab: 'leaderboard' });
    await settle();
    assert.equal(calls.length, 1, 'tabs, search, sorting and rows are all served from memory');
  } finally {
    page.restore();
  }

  // 2) the landing page: nothing until a tab is pressed, then exactly one GET
  for (const [id, tab] of [['nav-leaderboard', 'leaderboard'], ['nav-matrix', 'matrix']]) {
    const home = await bootPage('', { api });
    try {
      await home.settle();
      assert.equal(home.calls.length, 0, 'zero network on the landing page');
      await home.$(id).click();
      await home.settle();
      assert.deepEqual(home.calls.map((c) => c.method), ['GET'], `${id} is the explicit ask`);
      assert.equal(location.hash, `#${tab}`);
      assert.equal(home.$('lb-pane').hidden, tab !== 'leaderboard');
      assert.equal(home.$('mx-pane').hidden, tab !== 'matrix');
    } finally {
      home.restore();
    }
  }

  // 3) a deck link with &view=leaderboard: zero requests on load, and Wrapped goes back to the cards
  const enc = await web.encodeHash(cli.packShare(payload, { handle: '@afloresep' }));
  const deck = await bootPage(`#d=${enc}&view=leaderboard`, { api });
  try {
    await deck.settle();
    assert.equal(deck.calls.length, 1, '#d=...&view=leaderboard loads immediately');
    assert.equal(deck.$('lb-pane').hidden, false);
    assert.equal(deck.$('matrix-load-row').hidden, true);
    assert.equal(deck.$('matrix-back').title, 'Back to the cards');
    await deck.$('matrix-back').click();
    await deck.settle();
    assert.equal(deck.$('matrix').hidden, true);
    assert.equal(deck.$('deck').hidden, false);
    assert.equal(deck.calls.length, 1);
  } finally {
    deck.restore();
  }
});

test('cli prompts: handle prompt skips on Enter, cleans valid handle, and Matrix prompt stays 0-network unless confirmed', async () => {
  const { PassThrough } = await import('node:stream');
  const { promptHandle, promptMatrixShare, matrixViewLink } = await import('../src/cli-prompt.mjs');
  const { validateSubmission } = await import('../worker/src/validate.js');

  const askStreams = (reply) => {
    const input = new PassThrough();
    const output = new PassThrough();
    let written = '';
    output.on('data', (c) => { written += c; });
    input.end(`${reply}\n`);
    return { input, output, text: () => written };
  };

  // 1. Handle prompt: Enter skips, valid handle normalized, invalid handle safely ignored
  const skip = askStreams('');
  assert.equal(await promptHandle({ input: skip.input, output: skip.output, cleanHandle: cli.cleanHandle }), null);

  const okHandle = askStreams('afloresep');
  assert.equal(await promptHandle({ input: okHandle.input, output: okHandle.output, cleanHandle: cli.cleanHandle }), '@afloresep');

  const badHandle = askStreams('bad handle!');
  assert.equal(await promptHandle({ input: badHandle.input, output: badHandle.output, cleanHandle: cli.cleanHandle }), null);
  assert.match(badHandle.text(), /skipping handle/);

  // 2. Matrix prompt: default (Enter / n) makes ZERO network requests
  const view = cli.unpackShare(DEMO_SHARE);
  let calls = 0;
  const noFetch = async () => { calls++; throw new Error('must not fetch'); };
  for (const answer of ['', 'n', 'no']) {
    const io = askStreams(answer);
    const res = await promptMatrixShare({ input: io.input, output: io.output, view, handle: '@afloresep', apiBase: 'https://llm-wrapped-matrix.afloresep01.workers.dev', fetch: noFetch });
    assert.equal(res.submitted, false);
    assert.match(io.text(), /kept 100% local/);
  }
  assert.equal(calls, 0);

  // 3. Matrix prompt: 'y' sends valid 18-field payload with handle & exact Origin
  let captured = null;
  const mockFetch = async (url, init) => {
    captured = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ ok: true, id: 'sub_1234567890abcdef', updated: false }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const yesIo = askStreams('y');
  const yesRes = await promptMatrixShare({
    input: yesIo.input,
    output: yesIo.output,
    view,
    handle: '@afloresep',
    link: 'https://wrapped.afloresep.com/#d=abc',
    apiBase: 'https://llm-wrapped-matrix.afloresep01.workers.dev',
    fetch: mockFetch,
  });
  assert.equal(yesRes.submitted, true);
  assert.equal(yesRes.anonymous, false);
  assert.equal(captured.url, 'https://llm-wrapped-matrix.afloresep01.workers.dev/api/submit');
  assert.equal(captured.init.headers.Origin, 'https://wrapped.afloresep.com');
  assert.equal(captured.body.handle, '@afloresep');
  assert.equal(validateSubmission(captured.body).ok, true, 'CLI submission passes Worker validator');
  assert.match(yesIo.text(), /plotted on the 2026 Community Matrix \(as @afloresep\)/);
  assert.match(yesIo.text(), /https:\/\/wrapped\.afloresep\.com\/#d=abc&view=matrix/);

  // 4. Matrix prompt: 'a' sends anonymously (handle: null)
  const anonIo = askStreams('a');
  const anonRes = await promptMatrixShare({
    input: anonIo.input,
    output: anonIo.output,
    view,
    handle: '@afloresep',
    link: 'https://wrapped.afloresep.com/#d=abc',
    apiBase: 'https://llm-wrapped-matrix.afloresep01.workers.dev',
    fetch: mockFetch,
  });
  assert.equal(anonRes.submitted, true);
  assert.equal(anonRes.anonymous, true);
  assert.equal(captured.body.handle, null);
  assert.equal(validateSubmission(captured.body).ok, true);
  assert.equal(matrixViewLink('https://wrapped.afloresep.com/#d=xyz'), 'https://wrapped.afloresep.com/#d=xyz&view=matrix');
});
