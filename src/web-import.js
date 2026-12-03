// Import without the CLI: a ChatGPT or Claude.ai data export (conversations.json, or the .zip it
// comes in), or a payload written by `npx llm-wrapped --json`. Everything is parsed in this tab.
// Prompt text is scanned in memory with the same fixed word lists as the CLI and only counts are kept.
import { canonicalShare, packShare, unpackShare } from './hash.js';
import { promptStats, promptAudit, findMetaPrompts } from './core/prompts.js';
import { buildCompass, buildValues, survivalOdds } from './core/compass.js';
import { buildEras } from './core/eras.js';
import { buildHeatmap } from './core/heatmap.js';
import { longestStreak, localDay, dayDiff, normModel, prettyModel, activeHours } from './core/util.js';

// ───────────────────────────── zip (central directory + inflate) ─────────────────────────────
const MAX_FILE = 100 * 1024 * 1024;
const MAX_TEXT = 150 * 1024 * 1024;
function checkFile(blob) {
  if (blob.size > MAX_FILE) throw new Error('File exceeds the 100 MB import limit.');
}

const SIG_EOCD = 0x06054b50, SIG_EOCD64 = 0x06064b50, SIG_LOC64 = 0x07064b50, SIG_CD = 0x02014b50, SIG_LOCAL = 0x04034b50;
const view = async (blob, start, end) => new DataView(await blob.slice(start, end).arrayBuffer());
const u64 = (dv, at) => Number(dv.getBigUint64(at, true));

/** @returns {Promise<{name: string, method: number, compressedSize: number, size: number, offset: number}[]>} */
export async function listZip(blob) {
  checkFile(blob);
  const tailStart = Math.max(0, blob.size - 65_557);
  const tail = await view(blob, tailStart, blob.size);
  let at = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === SIG_EOCD) { at = i; break; }
  if (at < 0) throw new Error('not a zip file (no end-of-archive record)');
  let count = tail.getUint16(at + 10, true), cdSize = tail.getUint32(at + 12, true), cdOffset = tail.getUint32(at + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = at - 20;
    if (loc < 0 || tail.getUint32(loc, true) !== SIG_LOC64) throw new Error('unsupported zip (zip64 locator missing)');
    const end64 = await view(blob, u64(tail, loc + 8), u64(tail, loc + 8) + 56);
    if (end64.getUint32(0, true) !== SIG_EOCD64) throw new Error('unsupported zip (zip64 record missing)');
    count = u64(end64, 32);
    cdSize = u64(end64, 40);
    cdOffset = u64(end64, 48);
  }
  if (count * 46 > cdSize || cdOffset + cdSize > blob.size) throw new Error('Invalid zip directory size');
  const cd = await view(blob, cdOffset, cdOffset + cdSize);
  const utf8 = new TextDecoder();
  const entries = [];
  for (let p = 0, n = 0; n < count && p + 46 <= cd.byteLength; n++) {
    if (cd.getUint32(p, true) !== SIG_CD) throw new Error('corrupt zip (bad directory entry)');
    const method = cd.getUint16(p + 10, true);
    let compressedSize = cd.getUint32(p + 20, true), size = cd.getUint32(p + 24, true), offset = cd.getUint32(p + 42, true);
    const nameLen = cd.getUint16(p + 28, true), extraLen = cd.getUint16(p + 30, true), commentLen = cd.getUint16(p + 32, true);
    const name = utf8.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
    // zip64 extra field: the 8-byte values replace, in this order, whichever 4-byte fields are saturated
    for (let e = p + 46 + nameLen; e + 4 <= p + 46 + nameLen + extraLen;) {
      const id = cd.getUint16(e, true), len = cd.getUint16(e + 2, true);
      if (id === 1) {
        let q = e + 4;
        if (size === 0xffffffff) { size = u64(cd, q); q += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = u64(cd, q); q += 8; }
        if (offset === 0xffffffff) offset = u64(cd, q);
      }
      e += 4 + len;
    }
    entries.push({ name, method, compressedSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Decompressed text of one zip entry (stored or deflate). */
export async function readZipText(blob, entry, remaining = MAX_TEXT) {
  checkFile(blob);
  if (entry.size > remaining) throw new Error('Zip exceeds the uncompressed text limit.');
  const head = await view(blob, entry.offset, entry.offset + 30);
  if (head.getUint32(0, true) !== SIG_LOCAL) throw new Error('corrupt zip (bad file header)');
  const start = entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const data = blob.slice(start, start + entry.compressedSize);
  if (data.size !== entry.compressedSize) throw new Error('Invalid zip entry size');
  let stream = data.stream();
  if (entry.method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
  else if (entry.method !== 0) throw new Error(`unsupported zip compression (method ${entry.method})`);
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  const parts = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > remaining || size > entry.size) {
        await reader.cancel();
        throw new Error('Zip exceeds its uncompressed size limit.');
      }
      parts.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    reader.releaseLock();
  }
  if (size !== entry.size) throw new Error('Invalid uncompressed zip size');
  parts.push(decoder.decode());
  return parts.join('');
}

// ───────────────────────────── export formats ─────────────────────────────
/** 'chatgpt' | 'claude' | 'payload' | 'share' | null */
export function detectFormat(value) {
  if (Array.isArray(value)) {
    const first = value.find((x) => x && typeof x === 'object');
    if (!first) return null;
    if (first.mapping && typeof first.mapping === 'object') return 'chatgpt';
    if (Array.isArray(first.chat_messages)) return 'claude';
    return null;
  }
  if (value && typeof value === 'object') {
    if (value.schemaVersion === 1 && value.headline && value.compass) return 'payload';
    if (value.v === 1 && Array.isArray(value.t)) return 'share';
    if (Array.isArray(value.conversations)) return detectFormat(value.conversations);
  }
  return null;
}

const toMs = (t) => {
  if (typeof t === 'number' && Number.isFinite(t)) return t < 1e12 ? t * 1000 : t;
  if (typeof t === 'string') { const ms = Date.parse(t); return Number.isNaN(ms) ? null : ms; }
  return null;
};

/** ChatGPT conversations.json -> [{messages: [{role, ts, text, model}]}] */
export function parseChatGPT(conversations) {
  const out = [];
  for (const conv of conversations) {
    if (!conv?.mapping) continue;
    const fallback = toMs(conv.create_time);
    const messages = [];
    for (const node of Object.values(conv.mapping)) {
      const m = node?.message;
      const role = m?.author?.role;
      if (role !== 'user' && role !== 'assistant') continue;
      if (m.metadata?.is_visually_hidden_from_conversation) continue;
      const type = m.content?.content_type;
      if (type !== 'text' && type !== 'multimodal_text') continue;
      const text = (m.content.parts ?? []).filter((p) => typeof p === 'string').join('\n').trim();
      if (!text) continue;
      const ts = toMs(m.create_time) ?? fallback;
      if (ts == null) continue;
      messages.push({ role, ts, text, model: role === 'assistant' ? (m.metadata?.model_slug ?? null) : null });
    }
    if (messages.length) out.push({ messages: messages.sort((a, b) => a.ts - b.ts) });
  }
  return { source: 'ChatGPT', conversations: out };
}

/** Claude.ai conversations.json -> the same shape */
export function parseClaude(conversations) {
  const out = [];
  for (const conv of conversations) {
    if (!Array.isArray(conv?.chat_messages)) continue;
    const fallback = toMs(conv.created_at);
    const messages = [];
    for (const m of conv.chat_messages) {
      const role = m?.sender === 'human' ? 'user' : m?.sender === 'assistant' ? 'assistant' : null;
      if (!role) continue;
      let text = typeof m.text === 'string' ? m.text : '';
      if (!text && Array.isArray(m.content)) text = m.content.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n');
      text = text.trim();
      if (!text) continue;
      const ts = toMs(m.created_at) ?? fallback;
      if (ts == null) continue;
      messages.push({ role, ts, text, model: null });
    }
    if (messages.length) out.push({ messages: messages.sort((a, b) => a.ts - b.ts) });
  }
  return { source: 'Claude', conversations: out };
}

const countWords = (s) => { let n = 0; for (const _ of s.matchAll(/\S+/g)) n++; return n; };
const r1 = (x) => Math.round(x * 10) / 10;

/**
 * Aggregate a parsed chat export into the same payload shape the CLI writes (the subset the share
 * link carries). A chat export has no token counts, so volumes are messages and words.
 * @param {{source: string, conversations: {messages: {role: string, ts: number, text: string, model: string|null}[]}[]}} parsed
 * @param {{year?: number, handle?: string}} [options]
 */
export function buildWebPayload(parsed, options = {}) {
  let latest = -Infinity;
  for (const c of parsed.conversations) for (const m of c.messages) if (m.ts > latest) latest = m.ts;
  if (!Number.isFinite(latest)) throw new Error('no messages with a timestamp were found in this export');
  const year = options.year ?? new Date(latest).getFullYear();
  const inYear = (ts) => new Date(ts).getFullYear() === year;

  const prompts = [];
  const monthModel = new Map();
  const monthMessages = new Array(12).fill(0);
  const modelTotals = new Map();
  const days = new Set();
  let assistantMessages = 0, wordsTyped = 0, wordsReceived = 0, conversations = 0;
  let longest = null;
  parsed.conversations.forEach((conv, index) => {
    const ms = conv.messages.filter((m) => inYear(m.ts));
    if (!ms.length) return;
    conversations++;
    const replies = [];
    for (const m of ms) {
      const d = new Date(m.ts);
      monthMessages[d.getMonth()]++;
      days.add(localDay(m.ts));
      if (m.role === 'user') {
        prompts.push({ ts: m.ts, text: m.text, src: 'web_chat', session: `c${index}` });
        wordsTyped += countWords(m.text);
      } else {
        assistantMessages++;
        wordsReceived += countWords(m.text);
        replies.push(m.ts);
        if (m.model) {
          const model = normModel(m.model);
          const month = `${year}-${String(d.getMonth() + 1).padStart(2, '0')}`;
          if (!monthModel.has(month)) monthModel.set(month, new Map());
          monthModel.get(month).set(model, (monthModel.get(month).get(model) ?? 0) + 1);
          modelTotals.set(model, (modelTotals.get(model) ?? 0) + 1);
        }
      }
    }
    if (replies.length && (!longest || replies.length > longest.messages)) {
      longest = { messages: replies.length, duration_hours: r1((replies.at(-1) - replies[0]) / 3.6e6), active_hours: r1(activeHours(replies, 1800)), date: localDay(replies[0]) };
    }
  });
  if (!prompts.length) throw new Error(`no messages from ${year} were found in this export`);

  prompts.sort((a, b) => a.ts - b.ts);
  const { stats, byDay, reflexes } = promptStats(prompts, { web_chat: prompts.length });
  const meta = findMetaPrompts(prompts);
  const audit = promptAudit(prompts.filter((_, i) => !meta.has(i)));
  reflexes.actions_per_prompt = 0;

  const streak = longestStreak(days);
  const sortedDays = [...days].sort();
  const totalMessages = prompts.length + assistantMessages;
  const estimatedTokens = Math.round((wordsTyped + wordsReceived) * 1.33); // only used to place the "unhinged" axis

  // model mix per month comes from the assistant replies; the monthly volume is every message
  const eras = modelTotals.size
    ? buildEras(year, monthModel)
    : { models: [], series: ['Other'], months: monthMessages.map((_, i) => ({ month: `${year}-${String(i + 1).padStart(2, '0')}`, share_pct: { Other: 100 } })), chapters: [] };
  eras.months.forEach((m, i) => { m.total_tokens = monthMessages[i]; });

  const ranked = [...modelTotals.entries()].sort((a, b) => b[1] - a[1]);
  const metrics = {
    prompts: audit.prompts_audited,
    medianPromptChars: stats.median_prompt_chars,
    toolCalls: 0,
    subagents: 0,
    steeringPrompts: audit.ratios.steering_prompts,
    impatientPrompts: audit.frustration.prompts_with_why_fix_or_still,
    politePrompts: audit.politeness.prompts_with_please_or_thanks,
    pleasePrompts: audit.politeness.prompts_with_please,
    swearPrompts: audit.swears.prompts_with_any,
    sciencePrompts: audit.domain_signals.science_systems.prompts,
    saasPrompts: audit.domain_signals.saas_product.prompts,
    modelsTried: Math.max(modelTotals.size, 1),
    providerShares: [1],
    totalTokens: estimatedTokens,
    longestSessionTurns: longest?.messages ?? 0,
    longestSessionHours: longest?.active_hours ?? 0,
    longestStreakDays: streak.days,
  };
  const compass = buildCompass(metrics);
  const lastDay = sortedDays.at(-1);
  const sw = audit.swears;
  return {
    schemaVersion: 1,
    handle: options.handle ?? null,
    meta: { title: `LLM Wrapped ${year}`, year, first_activity: sortedDays[0], last_activity: lastDay, tool: 'llm-wrapped web import' },
    headline: {
      total_tokens: 0,
      output_tokens: 0,
      cache_hit_rate_pct: 0,
      estimated_share_of_total_pct: 0,
      est_api_cost_usd: 0,
      providers: 1,
      accounts: 1,
      models_used: modelTotals.size,
      sessions: conversations,
      active_days: days.size,
      days_in_period: dayDiff(`${year}-01-01`, lastDay) + 1,
      longest_streak_days: streak.days,
      human_prompts: stats.total_human_prompts,
      subagents_spawned: 0,
      tool_calls: 0,
    },
    top_providers: [{ label: parsed.source, share_pct: 100, cost_usd: 0, total_tokens: 0, top_model_display: ranked.length ? prettyModel(ranked[0][0]) : parsed.source }],
    top_models: ranked.slice(0, 5).map(([model, n]) => ({ display_name: prettyModel(model), share_pct: r1((100 * n) / Math.max(assistantMessages, 1)), total_tokens: 0, provider: parsed.source })),
    eras,
    compass,
    values: buildValues(metrics, compass),
    peak_chaos: {
      busiest_token_day: null,
      busiest_prompt_day: stats.busiest_prompt_day,
      longest_streak: streak,
      longest_session: longest,
      hourly_prompts_local: stats.hourly_local,
      peak_hour_local: stats.peak_hour_local,
      night_owl_pct_22_06: stats.after_22_or_before_6_pct,
      night_owl_pct_00_05: stats.night_owl_pct_00_05,
    },
    heatmap: buildHeatmap(year, byDay, days, { basis: 'prompts', peakDay: stats.busiest_prompt_day?.date ?? null, streak, lastDay }),
    reflexes,
    swear_jar: {
      total_occurrences: sw.total_occurrences,
      prompts_with_swears: sw.prompts_with_swears,
      swear_rate_pct: sw.swear_rate_pct,
      one_every_n_prompts: sw.one_every_n_prompts,
      top_word: sw.top_word,
      top_strong_word: sw.top_strong_word,
      by_lang: sw.by_lang,
    },
    survival_odds: survivalOdds(metrics),
    archetype: { name: compass.command.archetype.toUpperCase() },
    prompts: stats,
    prompt_audit: audit,
    web_export: {
      source: parsed.source,
      conversations,
      user_messages: prompts.length,
      assistant_messages: assistantMessages,
      words_typed: wordsTyped,
      words_received: wordsReceived,
    },
  };
}

// ───────────────────────────── the phone path: a prompt out, a JSON reply back ─────────────────────────────
/**
 * The prompt a person pastes into ChatGPT or Claude. It asks for counts and coordinates only, in one
 * fenced JSON object that parsePromptReply() reads. Nothing in it identifies the person.
 */
export function memoryPrompt(year = new Date().getFullYear()) {
  return `I am making my "LLM Wrapped ${year}" cards: a summary of how I used you this year.

Use what you can actually see about me: saved memory, past chats, this conversation. Estimate from that evidence. Where you cannot tell, guess low. Use 0, null or [] when you have nothing to go on.

Reply with ONLY one JSON object inside a \`\`\`json code fence. No text before or after it. Numbers are plain numbers, not strings.

{
  "source": "chatgpt" or "claude" (which one you are),
  "estimated_messages": messages I sent you in ${year},
  "estimated_active_days": days in ${year} on which I talked to you,
  "top_models": [{"name": "model name", "share_pct": 60}] (up to 5, shares add up to about 100),
  "top_topics": ["generic topic", "..."] (up to 5, most frequent first, 3 words each at most),
  "top_command": {"phrase": "a very short message I often send as my whole prompt, like yes or continue", "count": 0},
  "median_chars": typical length of one of my messages, in characters,
  "polite_count": my messages with please or thanks,
  "impatient_count": my messages that push back or demand (why, fix, still, wrong, again),
  "apologies": times I said sorry to you,
  "swears": {"by_lang": {"en": 0, "es": 0}, "top_word": "word or null", "top_word_count": 0},
  "peak_hour": 0 to 23, the local hour I write to you most,
  "night_owl_pct": percent of my messages sent between 22:00 and 06:00,
  "compass_command": {"x": 0, "y": 0} (x: -10 short vague asks, +10 long step-by-step instructions. y: -10 very polite, +10 bossy and impatient),
  "compass_vibe": {"x": 0, "y": 0} (x: -10 research, science and deep technical questions, +10 shipping products and business. y: -10 light, healthy use, +10 obsessive, at all hours),
  "roast": "exactly two dry sentences about my habits, built from the numbers above"
}

Rules: do not quote my messages. Do not name people, employers, projects or anything private; topics stay generic ("Python debugging", not a project name). The roast is deadpan and specific: no em dashes, no exclamation marks, no emoji, no "not X, but Y".
`;
}

const KNOWN_KEYS = ['estimated_messages', 'estimated_active_days', 'top_models', 'top_topics', 'top_command', 'median_chars', 'polite_count', 'impatient_count', 'compass_command', 'compass_vibe', 'roast'];
const looksLikeReply = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && KNOWN_KEYS.some((k) => k in v);

/** JSON.parse, then once more after undoing what chat apps and phone keyboards do to JSON. */
function parseLoose(text) {
  try {
    return JSON.parse(text);
  } catch { /* repaired below */ }
  const normalized = text.replace(/[“”„″]/g, '"').replace(/[‘’]/g, "'").replace(/[   ﻿​]/g, ' ');
  const parts = [];
  let pendingComma = -1;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === '"') {
      const start = i;
      while (++i < normalized.length && normalized[i] !== '"') {
        if (normalized[i] === '\\') i++;
      }
      if (i >= normalized.length) return undefined;
      parts.push(normalized.slice(start, i + 1));
      pendingComma = -1;
    } else if (normalized.startsWith('//', i)) {
      const end = normalized.indexOf('\n', i + 2);
      i = end < 0 ? normalized.length : end - 1;
    } else if (normalized.startsWith('/*', i)) {
      const end = normalized.indexOf('*/', i + 2);
      if (end < 0) return undefined;
      i = end + 1;
    } else {
      if (pendingComma >= 0 && (ch === '}' || ch === ']')) parts[pendingComma] = '';
      if (!/\s/.test(ch)) pendingComma = ch === ',' ? parts.length : -1;
      parts.push(ch);
    }
  }
  const repaired = parts.join('');
  try {
    return JSON.parse(repaired);
  } catch {
    return undefined;
  }
}

/** Index paired braces once, so stray openings in surrounding prose cannot hide a complete block. */
function* braceBlocks(text) {
  const stack = [];
  const ends = new Uint32Array(text.length);
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '{') stack.push(i);
    else if (stack.length && ch === '"') inString = true;
    else if (stack.length && ch === '}') ends[stack.pop()] = i + 1;
  }
  for (let i = 0; i < ends.length; i++) {
    if (!ends[i]) continue;
    yield text.slice(i, ends[i]);
    i = ends[i] - 1;
  }
}

function nestedReply(root) {
  const pending = [root];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    if (looksLikeReply(value)) return value;
    for (const child of Object.values(value).reverse()) {
      if (child && typeof child === 'object') pending.push(child);
    }
  }
  return null;
}

/** The reply object inside whatever was pasted: a code fence, prose around it, or bare JSON. */
export function extractReplyJson(text) {
  const raw = typeof text === 'string' ? text : '';
  if (raw.length > 200_000) throw new Error('Reply exceeds the 200,000 character limit.');
  const chunks = raw.split('```');
  // Prefer complete fenced replies. A language tag is simply prose before the opening brace.
  const candidates = chunks.filter((_, i) => i % 2 === 1 && i < chunks.length - 1);
  for (const chunk of [...candidates, raw]) {
    const trimmed = chunk.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const direct = nestedReply(parseLoose(trimmed));
      if (direct) return direct;
    }
    for (const block of braceBlocks(chunk)) {
      const reply = nestedReply(parseLoose(block));
      if (reply) return reply;
    }
  }
  return null;
}

// field cleaners: a reply is model output pasted by a stranger, so nothing is trusted
const num = (x) => {
  if (typeof x === 'number') return Number.isFinite(x) ? x : null;
  if (typeof x !== 'string') return null;
  const m = /-?\d[\d,_ ]*(?:\.\d+)?/.exec(x.replace(/[−–]/g, '-')); // "~4,200", "about 35%"
  if (!m) return null;
  const n = Number(m[0].replace(/[,_ ]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const clampInt = (x, lo, hi, fallback) => { const n = num(x); return n == null ? fallback : Math.round(Math.min(hi, Math.max(lo, n))); };
const label = (x, max) => {
  if (typeof x !== 'string') return '';
  const s = x.replace(/[\u0000-\u001f\u007f<>`]+/g, ' ').replace(/https?:\/\/\S+/gi, ' ').replace(/\s*[—–]\s*/g, ', ').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max).replace(/\s+\S*$/, '').trim() || s.slice(0, max) : s;
};
const axis = (pt, fallback) => {
  const x = num(pt?.x), y = num(pt?.y);
  const c = (n) => Math.round(Math.min(10, Math.max(-10, n)) * 10) / 10;
  return x == null || y == null ? fallback : { x: c(x), y: c(y) };
};
const SOURCES = [[/chat\s*gpt|openai|gpt/i, 'ChatGPT'], [/claude|anthropic/i, 'Claude'], [/gemini|bard/i, 'Gemini'], [/copilot/i, 'Copilot']];
const SWEAR_LANGS = ['en', 'es', 'fr', 'de', 'pt', 'it'];
const quadrant = (pt) => `${pt.y >= 0 ? 'top' : 'bottom'}-${pt.x < 0 ? 'left' : 'right'}`;

/**
 * A pasted reply to memoryPrompt() -> { kind: 'memory', payload, share, view }.
 * Accepts the bare JSON, a ```json fence, or either with prose around it. Every field is validated
 * and clamped; anything missing falls back to zero or "not recorded". The payload is marked
 * is_memory_estimate, so every card says "From chat memory" instead of passing for a log.
 * @param {string} text
 * @param {{year?: number, handle?: string, now?: number}} [options]
 */
export function parsePromptReply(text, options = {}) {
  const reply = extractReplyJson(text);
  if (!reply) throw new Error('No reply found in that text. Paste the whole answer, including the part that starts with { and ends with }.');
  const now = new Date(options.now ?? Date.now());
  const replyYear = clampInt(reply.year, 2000, 9999, null);
  const year = options.year ?? (replyYear && replyYear >= 2022 && replyYear <= now.getFullYear() ? replyYear : now.getFullYear());
  const lastDay = year === now.getFullYear() ? localDay(now.getTime()) : `${year}-12-31`;
  const daysInPeriod = dayDiff(`${year}-01-01`, lastDay) + 1;

  const messages = clampInt(reply.estimated_messages ?? reply.messages, 0, 2_000_000, 0);
  if (messages < 1) throw new Error('That reply has no message estimate (estimated_messages is 0 or missing). Ask again in a chat where memory or chat history is on.');
  const activeDays = clampInt(reply.estimated_active_days ?? reply.active_days, 1, daysInPeriod, Math.min(daysInPeriod, Math.max(1, Math.round(messages / 8))));
  const source = SOURCES.find(([re]) => re.test(String(reply.source ?? '')))?.[1] ?? 'AI chat';

  // models: names and shares, scaled down when the shares add up to more than 100
  const seen = new Set();
  let models = (Array.isArray(reply.top_models) ? reply.top_models : [])
    .map((m) => (typeof m === 'string' ? { name: m } : m))
    .map((m) => ({ name: label(m?.name ?? m?.model, 26), share: Math.min(100, Math.max(0, num(m?.share_pct ?? m?.share) ?? 0)) }))
    .filter((m) => m.name && !seen.has(m.name.toLowerCase()) && seen.add(m.name.toLowerCase()));
  // names without a share split the year evenly; next to models that have one, they are dropped
  if (models.some((m) => m.share > 0)) models = models.filter((m) => m.share > 0);
  models = models.slice(0, 5);
  if (models.length) models = models.every((m) => m.share === 0) ? models.map((m) => ({ ...m, share: 100 / models.length })) : models;
  const shareSum = models.reduce((a, m) => a + m.share, 0);
  if (shareSum > 100) models = models.map((m) => ({ ...m, share: (100 * m.share) / shareSum }));
  models = models.filter((m) => m.share > 0).sort((a, b) => b.share - a.share).map((m) => ({ ...m, share: r1(m.share) }));

  const topicSeen = new Set();
  const topics = (Array.isArray(reply.top_topics) ? reply.top_topics : [])
    .map((t) => label(typeof t === 'string' ? t : t?.name ?? t?.topic, 28))
    .filter((t) => t && !topicSeen.has(t.toLowerCase()) && topicSeen.add(t.toLowerCase()))
    .slice(0, 5);

  const tc = reply.top_command && typeof reply.top_command === 'object' ? reply.top_command : { phrase: reply.top_command };
  const phrase = label(tc.phrase ?? tc.command, 24).replace(/^["'“”‘’]+|["'“”‘’.]+$/g, '').toLowerCase();
  const phraseCount = clampInt(tc.count ?? tc.est_count ?? tc.estimated_count, 0, messages, 0);
  const topCommands = phrase && phraseCount > 0 ? [{ phrase, count: phraseCount }] : [];

  const medianChars = clampInt(reply.median_chars, 1, 20_000, 0); // 0 = not given: the cards leave it out
  const polite = clampInt(reply.polite_count, 0, messages, 0);
  const impatient = clampInt(reply.impatient_count, 0, messages, 0);
  const apologies = clampInt(reply.apologies, 0, messages, 0);
  const peakHour = clampInt(reply.peak_hour, 0, 23, null);
  const nightOwl = Math.min(100, Math.max(0, r1(num(reply.night_owl_pct) ?? 0)));

  // swears: counts per language (the six the cards know), plus one top word
  const sw = reply.swears && typeof reply.swears === 'object' ? reply.swears : {};
  const langCounts = sw.by_lang && typeof sw.by_lang === 'object' ? sw.by_lang : {};
  let byLang = SWEAR_LANGS.map((lang) => ({ lang, count: clampInt(langCounts[lang], 0, messages * 5, 0), words: [] })).filter((l) => l.count > 0).sort((a, b) => b.count - a.count);
  const looseTotal = clampInt(typeof reply.swears === 'number' || typeof reply.swears === 'string' ? reply.swears : sw.total, 0, messages * 5, 0);
  if (!byLang.length && looseTotal > 0) byLang = [{ lang: 'en', count: looseTotal, words: [] }];
  const swearTotal = byLang.reduce((a, l) => a + l.count, 0);
  const word = label(sw.top_word, 16).toLowerCase().replace(/[^\p{L}\p{N}*'-]/gu, '');
  let topWord = null;
  if (swearTotal > 0 && word && word !== 'null' && word !== 'none') {
    topWord = { word, lang: byLang[0].lang, count: clampInt(sw.top_word_count, 1, byLang[0].count, 1) };
    byLang[0].words = [{ word, count: topWord.count }];
  }
  const swearPrompts = Math.min(swearTotal, messages);

  // the compasses: the deterministic formulas place what they can, then the assistant's own reading wins
  const vibeGuess = axis(reply.compass_vibe, null);
  const science = vibeGuess ? Math.round(50 - 5 * vibeGuess.x) : 0;
  const metrics = {
    prompts: messages,
    medianPromptChars: medianChars || 180, // 180 is the neutral point of the prompt-length axis
    toolCalls: 0,
    subagents: 0,
    steeringPrompts: 0,
    impatientPrompts: impatient,
    politePrompts: polite,
    pleasePrompts: polite,
    swearPrompts,
    sciencePrompts: science,
    saasPrompts: vibeGuess ? 100 - science : 0,
    modelsTried: Math.max(models.length, 1),
    providerShares: [1],
    totalTokens: Math.round(messages * medianChars * 1.5), // only used to place the "unhinged" axis when the reply has no vibe point
    longestSessionTurns: 0,
    longestSessionHours: 0,
    longestStreakDays: 0,
  };
  const compass = buildCompass(metrics);
  const values = buildValues(metrics, compass);
  if (!medianChars) {
    compass.command.x.metrics.median_prompt_chars = 0;
    values.find((v) => v.key === 'verbosity').stat = 'no signal';
  }
  const place = (key, pt) => {
    const c = compass[key];
    c.point = pt;
    c.quadrant = quadrant(pt);
    c.archetype = c.quadrants[c.quadrant];
  };
  place('command', axis(reply.compass_command, compass.command.point));
  const vibe = vibeGuess ?? compass.vibe.point;
  place('vibe', vibe);
  place('stack', { x: vibe.x, y: compass.stack.point.y }); // vibe and stack share their X axis

  const roastText = label(reply.roast, 320).replace(/^["“]+|["”]+$/g, '').replace(/!+/g, '.');
  const roastLines = roastText.split(/(?<=[.?])\s+/).map((l) => l.trim()).filter(Boolean).slice(0, 3);
  // the stock verdict counts subagents, which a chat has none of
  const odds = survivalOdds(metrics);
  const tier = odds.odds_pct >= 85 ? 'Safe.' : odds.odds_pct >= 65 ? 'Probably safe.' : odds.odds_pct >= 45 ? 'Coin flip.' : odds.odds_pct >= 25 ? 'Flagged.' : 'Not safe.';
  odds.verdict = `${polite.toLocaleString('en-US')} polite. ${impatient.toLocaleString('en-US')} impatient. ${tier}`;

  const hourly = new Array(24).fill(0);
  if (peakHour != null) hourly[peakHour] = 1;
  const month = (i) => `${year}-${String(i + 1).padStart(2, '0')}`;
  const sourceKey = source === 'AI chat' ? 'chat' : source;
  const payload = {
    schemaVersion: 1,
    is_memory_estimate: true,
    handle: options.handle ?? null,
    meta: { title: `LLM Wrapped ${year}`, year, first_activity: null, last_activity: null, tool: 'llm-wrapped memory prompt' },
    headline: {
      total_tokens: 0,
      output_tokens: 0,
      cache_hit_rate_pct: 0,
      estimated_share_of_total_pct: 100,
      est_api_cost_usd: 0,
      providers: 1,
      accounts: 1,
      models_used: models.length,
      sessions: 0,
      active_days: activeDays,
      days_in_period: daysInPeriod,
      longest_streak_days: 0,
      human_prompts: messages,
      subagents_spawned: 0,
      tool_calls: 0,
    },
    top_providers: [{ label: sourceKey, share_pct: 100, cost_usd: 0, total_tokens: 0, top_model_display: models[0]?.name ?? sourceKey }],
    top_models: models.map((m) => ({ display_name: m.name, share_pct: m.share, total_tokens: 0, provider: sourceKey })),
    // no monthly series in an estimate: the eras card draws the model mix instead
    eras: { models: [], series: ['Other'], months: Array.from({ length: 12 }, (_, i) => ({ month: month(i), total_tokens: 0, share_pct: { Other: 100 } })), chapters: [] },
    compass,
    values,
    peak_chaos: {
      busiest_token_day: null,
      busiest_prompt_day: null,
      longest_streak: { days: 0, start: null, end: null },
      longest_session: null,
      hourly_prompts_local: hourly,
      peak_hour_local: peakHour,
      night_owl_pct_22_06: nightOwl,
      night_owl_pct_00_05: 0,
    },
    heatmap: null,
    reflexes: {
      top_command: topCommands[0] ?? null,
      top_commands: topCommands,
      median_chars: medianChars,
      short_prompts_pct: 0,
      short_prompts_count: 0,
      p95_chars: 0,
      max_chars: 0,
      actions_per_prompt: 0,
      apologies_count: apologies,
      rollback_count: 0,
      all_caps_yells: 0,
      panic_punctuation: 0,
      retry_loop_count: 0,
    },
    swear_jar: {
      total_occurrences: swearTotal,
      prompts_with_swears: swearPrompts,
      swear_rate_pct: r1((100 * swearPrompts) / messages),
      one_every_n_prompts: swearTotal ? Math.max(1, Math.round(messages / swearTotal)) : null,
      top_word: topWord,
      top_strong_word: null,
      by_lang: byLang,
    },
    survival_odds: odds,
    archetype: { name: compass.command.archetype.toUpperCase() },
    prompt_audit: {
      prompts_audited: messages,
      politeness: { prompts_with_please_or_thanks: polite, prompts_with_please: polite, words: {} },
      frustration: { prompts_with_why_fix_or_still: impatient, words: {} },
      language: { prompts_with_any_spanish: 0 },
    },
    web_export: { source: sourceKey === 'chat' ? 'AI chat' : source, conversations: 0, user_messages: messages, assistant_messages: 0, words_typed: 0, words_received: 0, is_memory_estimate: true, top_topics: topics },
  };
  if (roastLines.length) payload.agent = { archetype: compass.command.archetype, roast: roastLines };
  const share = packShare(payload);
  return { kind: 'memory', payload, share, view: unpackShare(share) };
}

// ───────────────────────────── entry points ─────────────────────────────
/**
 * Any supported JSON value -> { kind, share, view }. `share` is the compact object behind a #d= link.
 * @param {unknown} value parsed JSON
 * @param {{year?: number, handle?: string}} [options]
 */
export function importJson(value, options = {}) {
  const kind = detectFormat(value);
  if (!kind) throw new Error('This is not a ChatGPT or Claude export, nor an llm-wrapped payload. Expected conversations.json.');
  let share;
  if (kind === 'share') share = canonicalShare(value);
  else if (kind === 'payload') share = packShare(value, { handle: options.handle ?? value.handle });
  else {
    const list = Array.isArray(value) ? value : value.conversations;
    share = packShare(buildWebPayload(kind === 'chatgpt' ? parseChatGPT(list) : parseClaude(list), options));
  }
  return { kind, share, view: unpackShare(share) };
}

const CONVERSATIONS = /(^|\/)conversations(-\d+)?\.json$/i;

/** A File or Blob: .json, or the export .zip (conversations.json is found inside, split files are merged). */
export async function importFile(file, options = {}) {
  checkFile(file);
  const magic = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const isZip = magic[0] === 0x50 && magic[1] === 0x4b && (magic[2] === 3 || magic[2] === 5);
  if (!isZip) {
    let value;
    try {
      value = JSON.parse(await file.text());
    } catch {
      throw new Error('That file is not valid JSON. Pick conversations.json or the export .zip.');
    }
    return importJson(value, options);
  }
  const entries = (await listZip(file)).filter((e) => CONVERSATIONS.test(e.name)).sort((a, b) => a.name.length - b.name.length || (a.name < b.name ? -1 : 1));
  if (!entries.length) throw new Error('No conversations.json inside this zip. Use the data export from ChatGPT or Claude settings.');
  const depth = entries[0].name.split('/').length;
  let remaining = MAX_TEXT;
  let merged = null;
  for (const e of entries.filter((x) => x.name.split('/').length === depth)) {
    const value = JSON.parse(await readZipText(file, e, remaining));
    remaining -= e.size; // verified against the actual stream length
    const list = Array.isArray(value) ? value : value?.conversations;
    if (!Array.isArray(list)) continue;
    merged ??= [];
    for (const item of list) merged.push(item);
  }
  if (!merged) throw new Error('conversations.json in this zip has an unexpected shape.');
  return importJson(merged, options);
}
