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
  assert.match(text(renderCard('eras', anon)), /npx llm-wrapped LLM Wrapped 2026$/);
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
    else assert.match(html, /<footer class="sig"><code>npx llm-wrapped<\/code><span><span class="fit" data-fit="\d+">From chat memory<\/span><\/span><\/footer>/, key);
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
  for (const f of ['index.html', 'styles.css', 'src/main.js', 'src/hash.js', 'src/cards.js', 'src/story.js', 'src/export-png.js', 'src/web-import.js', 'src/demo-data.js', 'fonts/archivo-normal.woff2', 'fonts/archivo-italic.woff2', 'fonts/martianmono-normal.woff2']) {
    assert.ok(existsSync(join(web_, f)), `web/${f}`);
  }
  for (const font of readdirSync(join(web_, 'fonts'))) assert.equal(readFileSync(join(web_, 'fonts', font)).toString('latin1', 0, 4), 'wOF2', `${font} is a woff2 file`);
  const sources = ['index.html', 'styles.css', ...readdirSync(join(web_, 'src')).filter((f) => f.endsWith('.js')).map((f) => `src/${f}`), ...readdirSync(join(web_, 'src/core')).map((f) => `src/core/${f}`)];
  // three outbound links, all plain <a href>: the coffee page and the two header icons
  const allowed = /^https:\/\/buymeacoffee\.com\/afloresep$|^https:\/\/x\.com\/afloresep$|^https:\/\/github\.com\/afloresep\/llm-wrapped$|^http:\/\/www\.w3\.org\//;
  for (const f of sources) {
    const code = readFileSync(join(web_, f), 'utf8');
    for (const [url] of code.matchAll(/https?:\/\/[^\s"'`<>)\\]+/g)) {
      if (f.startsWith('src/core/') || f === 'src/web-import.js' || f === 'src/hash.js') continue; // regexes and comments that mention URLs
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
  // X and GitHub sit beside the theme toggle in both headers (landing and deck), as icon links that open in a new tab
  const iconLink = (href, label) => new RegExp(`<a class="icon-btn" href="${href}" target="_blank" rel="noopener noreferrer" aria-label="${label}">\\s*<svg class="mark"[^>]*aria-hidden="true">`, 'g');
  assert.equal(page.match(iconLink('https://x\\.com/afloresep', '@afloresep on X')).length, 2);
  assert.equal(page.match(iconLink('https://github\\.com/afloresep/llm-wrapped', 'llm-wrapped on GitHub')).length, 2);
  for (const header of [/<header class="masthead">[\s\S]*?<\/header>/, /<header class="topbar">[\s\S]*?<\/header>/]) {
    const html = header.exec(page)[0];
    const order = ['@afloresep on X', 'llm-wrapped on GitHub', 'aria-label="Dark mode"'].map((s) => html.indexOf(s));
    assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], 'X, GitHub, then the theme toggle');
  }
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
  assert.match(readFileSync(join(web_, 'src/main.js'), 'utf8'), /Saved \$\{what\} · 0 bytes uploaded\. Made you laugh\? <a href="\$\{COFFEE\}"[^>]*>Buy @afloresep a coffee →<\/a>/);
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
