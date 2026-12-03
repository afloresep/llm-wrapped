import { join } from 'node:path';
import { parseIso, normModel, localDay } from '../util.mjs';

const FIELDS = ['inputTokens', 'cachedReadTokens', 'cacheCreationTokens', 'outputTokens'];
const ZERO = [0, 0, 0, 0];

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
const vec = (node) => FIELDS.map((k) => num(node?.[k]));
const eq = (a, b) => a.every((n, i) => n === b[i]);
const add = (a, b) => a.map((n, i) => n + b[i]);
const sub = (a, b) => a.map((n, i) => n - b[i]);

function splitTokens(stats) {
  const input = num(stats?.inputTokens);
  const cached = Math.min(num(stats?.cachedReadTokens), input);
  return {
    inp: input - cached,
    cr: cached,
    cw: num(stats?.cacheCreationTokens),
    out: num(stats?.outputTokens),
    calls: num(stats?.modelCalls),
  };
}

function pieces(node) {
  const total = splitTokens(node);
  const usage = node?.modelUsage;
  if (usage && typeof usage === 'object') {
    const entries = Object.entries(usage).filter(([, stats]) => stats && typeof stats === 'object');
    if (entries.length) {
      const parts = entries.map(([model, stats]) => ({ model, ...splitTokens(stats) }));
      const got = parts.reduce((a, p) => add(a, [p.inp, p.cr, p.cw, p.out]), ZERO);
      const rest = sub([total.inp, total.cr, total.cw, total.out], got);
      if (rest.some((n) => n > 0)) {
        const model = typeof node.primaryModelId === 'string' && node.primaryModelId ? node.primaryModelId : 'grok-unknown';
        parts.push({ model, inp: rest[0], cr: rest[1], cw: rest[2], out: rest[3], calls: 0 });
      }
      return parts;
    }
  }
  const model = typeof node?.primaryModelId === 'string' && node.primaryModelId ? node.primaryModelId : 'grok-unknown';
  return [{ model, ...total }];
}

export function grokUsageEvents(doc) {
  if (!doc || typeof doc !== 'object') return [];
  const turns = Array.isArray(doc.turns) ? doc.turns : [];
  const session = doc.session && typeof doc.session === 'object' ? doc.session : null;
  let nodes = [];
  if (turns.length && session) {
    const sum = turns.map(vec).reduce(add, ZERO);
    const total = vec(session);
    if (eq(sum, total)) nodes = turns.map((turn) => ({ node: turn, when: turn.endedAt }));
    else {
      let prev = ZERO;
      const mono = turns.every((turn) => {
        const cur = vec(turn);
        const ok = sub(cur, prev).every((n) => n >= 0);
        prev = cur;
        return ok;
      });
      if (mono && eq(vec(turns[turns.length - 1]), total)) {
        nodes = [{ node: session, when: turns[turns.length - 1].endedAt || doc.updatedAt }];
      }
    }
  }
  if (!nodes.length && session && vec(session).some((n) => n > 0)) nodes = [{ node: session, when: doc.updatedAt }];

  const sid = typeof doc.sessionId === 'string' ? doc.sessionId : null;
  const events = [];
  for (const { node, when } of nodes) {
    for (const piece of pieces(node)) {
      if (piece.inp + piece.cr + piece.cw + piece.out <= 0) continue;
      events.push({ ...piece, when, sid, calls: piece.calls || 1 });
    }
  }
  return events;
}

function decodeCwd(dirName) {
  try {
    const cwd = decodeURIComponent(dirName);
    return cwd.startsWith('/') || /^[A-Za-z]:[\\/]/.test(cwd) ? cwd : null;
  } catch {
    return null;
  }
}

export function readGrok(guard, period) {
  const root = join(guard.home, '.grok');
  if (!guard.exists(root)) return null;
  const usageFiles = guard.walk(join(root, 'agent-host', 'sessions'), /^usage\.json$/);
  const promptFiles = guard.walk(join(root, 'sessions'), /^prompt_history\.jsonl$/);
  if (!usageFiles.length && !promptFiles.length) return null;

  const cwdBySession = new Map();
  const prompts = [];
  for (const path of promptFiles) {
    const buf = guard.readFile(path, 'grok');
    if (!buf) continue;
    const cwd = decodeCwd(path.split(/[\\/]/).at(-2) ?? '');
    for (const line of buf.toString('utf8').split('\n')) {
      if (!line) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      const ts = parseIso(row.timestamp);
      const text = typeof row.prompt === 'string' ? row.prompt : '';
      const session = typeof row.session_id === 'string' ? row.session_id : null;
      if (session && cwd && !cwdBySession.has(session)) cwdBySession.set(session, cwd);
      if (!text || !period.has(ts)) continue;
      prompts.push({ ts, text, src: 'grok', session: session ? `grok:${session}` : 'grok' });
    }
  }

  const records = [];
  const sessions = new Set();
  for (const path of usageFiles) {
    const doc = guard.readJson(path, 'grok');
    if (!doc) continue;
    let used = false;
    for (const ev of grokUsageEvents(doc)) {
      const ts = parseIso(ev.when);
      if (!period.has(ts)) continue;
      records.push({
        ts,
        provider: 'grok',
        model: normModel(ev.model),
        rawModel: ev.model,
        inp: ev.inp,
        cr: ev.cr,
        cw: ev.cw,
        out: ev.out,
        cw1h: 0,
        calls: ev.calls,
        session: ev.sid ? `grok:${ev.sid}` : 'grok',
        day: localDay(ts),
        proj: { cwd: (ev.sid && cwdBySession.get(ev.sid)) || null },
      });
      used = true;
    }
    if (used) sessions.add(doc.sessionId || path);
  }
  if (!records.length && !prompts.length) return null;
  return { records, prompts, sessions: sessions.size };
}
