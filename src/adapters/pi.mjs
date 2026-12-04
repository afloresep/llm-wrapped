// Pi (pi-coding-agent) session transcripts: ~/.pi/agent/sessions/<project>/<stamp>_<id>.jsonl.
//
// One JSONL record per event. Message records look like:
//   { type: 'message', timestamp, message: { role, provider, model, content: [...], usage: {
//       input, output, cacheRead, cacheWrite, reasoning, totalTokens,
//       cost: { total, totalFromProvider } } } }
// usage.totalTokens = input + output + cacheRead, so `input` already excludes cache reads.
// usage.cost is ignored: every source is list-priced from the same snapshot, so the receipt's
// LIST VALUE means one thing whatever tool the tokens came from.
//
// Harness injections (verification reminders, subagent notices, todo reminders) are written as
// `type: 'custom_message'` records: they are skipped, because they are not something a person typed.
import { join } from 'node:path';
import { normModel, localDay } from '../util.mjs';

/** Tools that spawn a Pi subagent, mirroring Claude's subagent sessions. */
const SUBAGENT_TOOLS = new Set(['subagent_run', 'subagent_continue']);

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

/** The text a person typed: a string, or the text parts of a content array. */
function promptText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n');
}

/** Message records carry epoch ms; header records carry an ISO string. */
function stamp(row) {
  if (typeof row?.timestamp === 'number') return row.timestamp;
  const t = Date.parse(row?.timestamp ?? '');
  return Number.isNaN(t) ? null : t;
}

export function readPi(guard, period) {
  const root = join(guard.home, '.pi', 'agent', 'sessions');
  if (!guard.exists(root)) return null;
  const files = guard.walk(root, /^[^/\\]+\.jsonl$/);
  if (!files.length) return null;

  const records = [];
  const prompts = [];
  const sessions = new Set();
  let toolCalls = 0;
  let subagents = 0;

  for (const path of files) {
    // The file name is <stamp>_<uuid>.jsonl: a session id that never carries a project path.
    const file = path.split(/[\\/]/).pop() ?? '';
    const session = `pi:${file.replace(/\.jsonl$/, '')}`;
    const buf = guard.readFile(path, 'pi');
    if (!buf) continue;
    let counted = false;

    for (const line of buf.toString('utf8').split('\n')) {
      if (!line) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (row?.type !== 'message') continue; // custom_message: harness injections, not prompts
      const msg = row.message;
      if (!msg || typeof msg !== 'object') continue;
      const ts = stamp(row);
      const inPeriod = ts !== null && period.has(ts);

      if (msg.role === 'user') {
        const text = promptText(msg.content);
        if (!text || !inPeriod) continue;
        prompts.push({ ts, text, src: 'pi', session });
        counted = true;
        continue;
      }
      if (msg.role !== 'assistant') continue;

      for (const part of Array.isArray(msg.content) ? msg.content : []) {
        if (!inPeriod || !part || part.type !== 'toolCall') continue;
        toolCalls++;
        if (SUBAGENT_TOOLS.has(part.name)) subagents++;
        counted = true;
      }

      const usage = msg.usage;
      if (!usage || !inPeriod) continue;
      const inp = num(usage.input);
      const cr = num(usage.cacheRead);
      const cw = num(usage.cacheWrite);
      const out = num(usage.output);
      if (inp + cr + cw + out <= 0) continue;
      const model = typeof msg.model === 'string' && msg.model ? msg.model : 'unknown';
      records.push({
        ts,
        provider: 'pi',
        model: normModel(model),
        rawModel: model,
        inp,
        cr,
        cw,
        out,
        cw1h: 0,
        calls: 1,
        session,
        day: localDay(ts),
        proj: { cwd: null }, // session directories encode project paths: never read them
      });
      counted = true;
    }

    if (counted) sessions.add(session);
  }

  if (!records.length && !prompts.length) return null;
  return { records, prompts, sessions: sessions.size, toolCalls, subagents };
}
