// T3 Code adapter (read-only SQLite). Provides:
//   - agent activity: threads, runs, sub-agents, tool calls
//   - human prompts typed into T3
//   - token usage for providers that keep no token log of their own (e.g. Antigravity)
//   - the usage scan cache, which preserves Claude Code records after transcripts are deleted
// Provider *instance* names can embed a profile name, so every provider key is folded to its vendor.
import { join } from 'node:path';
import { readdirSync } from 'node:fs';
import { parseIso, normModel, foldProvider, localDay, bump } from '../util.mjs';

const userdata = (guard) => join(guard.home, '.t3', 'userdata');

/** Newest usage-scan-cache-v*.json, or null. */
export function loadScanCache(guard) {
  const dir = userdata(guard);
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => /^usage-scan-cache-v\d+\.json$/.test(n));
  } catch {
    return null;
  }
  if (!names.length) return null;
  names.sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]));
  const scan = guard.readJson(join(dir, names[0]), 't3');
  return scan && scan.files && Array.isArray(scan.models) && Array.isArray(scan.sessions) ? scan : null;
}

const AUTOMATED_KEYS = ['notification', 'delegatedCompletion', 'scheduledTaskId', 'idleCompaction', 'workflowScript', 'senderThreadId'];
const TOOL_ITEM_TYPES = ['command_execution', 'dynamic_tool', 'file_change', 'file_search', 'web_search'];
/** Providers with a native adapter: their T3 token columns would double-count. */
const NATIVE_TOKEN_LOGS = new Set(['claude', 'codex', 'opencode', 'gemini', 'grok', 'pi']);

const counter = () => new Map();
const toObj = (m) => Object.fromEntries([...m.entries()].sort((a, b) => b[1] - a[1]));

export async function readT3(guard, period) {
  const v2 = await guard.openDb(join(userdata(guard), 'statev2.sqlite'), 't3');
  if (!v2 || !v2.hasTable('orchestration_v2_projection_threads')) {
    v2?.close();
    return null;
  }
  const v1 = await guard.openDb(join(userdata(guard), 'state.sqlite'), 't3');
  const hasV1 = !!v1 && v1.hasTable('projection_turns');

  try {
    // ---- projects (titles + roots stay in memory; only used for --include-projects)
    const projTitle = new Map();
    const projRoots = [];
    if (v2.hasTable('projection_projects')) {
      for (const r of v2.all('select project_id, title, workspace_root from projection_projects')) {
        projTitle.set(r.project_id, r.title);
        if (r.workspace_root) projRoots.push({ root: String(r.workspace_root).replace(/\/+$/, ''), title: r.title });
      }
    }

    // ---- threads
    const threads = new Map();
    for (const r of v2.iterate(
      `select thread_id, project_id, default_provider, created_at,
              json_extract(payload_json, '$.lineage.relationshipToParent') as rel
       from orchestration_v2_projection_threads`,
    )) {
      threads.set(r.thread_id, {
        project: projTitle.get(r.project_id) ?? null,
        provider: foldProvider(r.default_provider),
        created: parseIso(r.created_at),
        sub: r.rel === 'subagent',
      });
    }
    const th = [...threads.values()].filter((t) => period.has(t.created));

    // ---- runs (v2) + turns (v1, before the v2 store existed)
    const runs = [];
    for (const r of v2.iterate(
      `select thread_id, provider, requested_at, completed_at, status,
              json_extract(payload_json, '$.startedAt') as started,
              json_extract(payload_json, '$.modelSelection.model') as model
       from orchestration_v2_projection_runs`,
    )) {
      runs.push({
        thread: r.thread_id,
        provider: foldProvider(r.provider),
        ts: parseIso(r.requested_at),
        start: parseIso(r.started),
        end: parseIso(r.completed_at),
        status: r.status,
        model: r.model,
        gen: 'v2',
      });
    }
    const v1Proj = new Map();
    let v1Sub = 0;
    let v1Bg = 0;
    let v1Tools = 0;
    const activityTs = [];
    // T3 stores UTC ISO-8601 timestamps, so the period can be filtered in SQL by string comparison
    const isoStart = new Date(period.startMs).toISOString();
    const isoEnd = new Date(period.endMs).toISOString();
    const pushStamps = (joined) => {
      if (!joined) return;
      for (const s of joined.split(',')) {
        const ts = Date.parse(s);
        if (period.has(ts)) activityTs.push(ts);
      }
    };
    if (hasV1) {
      const v1Prov = new Map(v1.all('select thread_id, provider_name from projection_thread_sessions').map((r) => [r.thread_id, r.provider_name]));
      const v1Title = new Map(v1.all('select project_id, title from projection_projects').map((r) => [r.project_id, r.title]));
      for (const r of v1.all('select thread_id, project_id from projection_threads')) v1Proj.set(r.thread_id, v1Title.get(r.project_id) ?? null);
      for (const r of v1.iterate('select thread_id, requested_at, started_at, completed_at, state from projection_turns')) {
        runs.push({
          thread: r.thread_id,
          provider: foldProvider(v1Prov.get(r.thread_id) ?? threads.get(r.thread_id)?.provider ?? 'unknown'),
          ts: parseIso(r.requested_at),
          start: parseIso(r.started_at),
          end: parseIso(r.completed_at),
          status: r.state,
          model: null,
          gen: 'v1',
        });
      }
      // one aggregate scan: per-row results are slow to cross into JS, a concatenated column is not
      const a = v1.get(
        `select sum(kind = 'tool.started') as tools,
                sum(case when kind = 'task.started' and json_extract(payload_json, '$.taskType') = 'local_agent' then 1 else 0 end) as agents,
                sum(case when kind = 'task.started' and json_extract(payload_json, '$.taskType') = 'local_bash' then 1 else 0 end) as shells,
                group_concat(created_at) as stamps
         from projection_thread_activities where created_at >= ? and created_at <= ?`,
        isoStart,
        isoEnd,
      );
      v1Tools = a?.tools ?? 0;
      v1Sub = a?.agents ?? 0;
      v1Bg = a?.shells ?? 0;
      pushStamps(a?.stamps);
    }
    const runsIn = runs.filter((r) => period.has(r.ts));
    const projOf = (tid) => threads.get(tid)?.project ?? v1Proj.get(tid) ?? null;

    // ---- messages: human prompts vs agent/automated ones
    const prompts = [];
    let agentMsgs = 0;
    let assistantMsgs = 0;
    for (const r of v2.iterate(
      `select thread_id, role, created_at, case when role = 'assistant' then null else payload_json end as payload_json
       from orchestration_v2_projection_messages`,
    )) {
      const ts = parseIso(r.created_at);
      if (!period.has(ts)) continue;
      activityTs.push(ts);
      if (r.role === 'assistant') {
        assistantMsgs++;
        continue;
      }
      let p;
      try {
        p = JSON.parse(r.payload_json);
      } catch {
        continue;
      }
      const automated = AUTOMATED_KEYS.some((k) => k in p);
      if (p.createdBy === 'user' && !automated) {
        prompts.push({ ts, text: p.text || '', src: `t3_${p.creationSource}`, session: `t3:${r.thread_id}` });
      } else {
        agentMsgs++;
      }
    }

    // ---- sub-agents and tool calls
    const subsByProvider = counter();
    let subsV2 = 0;
    for (const r of v2.iterate('select provider, started_at from orchestration_v2_projection_subagents')) {
      const ts = parseIso(r.started_at);
      if (ts !== null && !period.has(ts)) continue;
      subsV2++;
      bump(subsByProvider, foldProvider(r.provider));
    }
    const items = counter();
    for (const r of v2.all(
      `select type, count(*) as n, group_concat(updated_at) as stamps
       from orchestration_v2_projection_turn_items
       where updated_at is null or (updated_at >= ? and updated_at <= ?) group by 1`,
      isoStart,
      isoEnd,
    )) {
      bump(items, r.type, r.n);
      pushStamps(r.stamps);
    }
    const toolBreakdown = Object.fromEntries(TOOL_ITEM_TYPES.map((t) => [t, items.get(t) ?? 0]));
    const toolsV2 = Object.values(toolBreakdown).reduce((a, b) => a + b, 0);

    // ---- token usage recorded by T3 itself, used only for providers without a native token log
    const records = [];
    const pending = [];
    for (const r of v2.iterate(
      `select pth.provider as provider, t.thread_id as thread_id, t.started_at as started_at,
              json_extract(t.payload_json, '$.turnTokenUsage') as usage,
              json_extract(t.payload_json, '$.model') as turn_model,
              json_extract(r.payload_json, '$.modelSelection.model') as run_model,
              r.provider as run_provider
       from orchestration_v2_projection_provider_turns t
       join orchestration_v2_projection_provider_threads pth on pth.provider_thread_id = t.provider_thread_id
       left join orchestration_v2_projection_run_attempts a on a.attempt_id = t.run_attempt_id
       left join orchestration_v2_projection_runs r on r.run_id = a.run_id`,
    )) {
      const provider = foldProvider(r.provider);
      if (NATIVE_TOKEN_LOGS.has(provider) || !r.usage) continue;
      const ts = parseIso(r.started_at);
      if (!period.has(ts)) continue;
      let u;
      try {
        u = JSON.parse(r.usage);
      } catch {
        continue;
      }
      const iAll = u.inputTokens || 0;
      const cr = u.cachedInputTokens || 0;
      const cw = u.cacheCreationTokens || 0;
      // a turn running inside another provider's run inherits that run's model: not this provider's
      const foreign = r.run_provider != null && foldProvider(r.run_provider) !== provider;
      const model = foreign ? null : r.run_model || r.turn_model || null;
      const rec = {
        ts,
        provider,
        model: model ? normModel(model) : null,
        rawModel: model,
        inp: Math.max(iAll - cr - cw, 0), // inputTokens includes cached tokens
        cr,
        cw,
        out: u.outputTokens || 0,
        cw1h: 0,
        session: `t3:${r.thread_id}`,
        day: localDay(ts),
        proj: { name: projOf(r.thread_id) },
      };
      records.push(rec);
      if (!rec.model) pending.push(rec);
    }
    if (pending.length) {
      // unknown model -> that provider's dominant model
      const byProv = new Map();
      for (const r of records) {
        if (!r.model) continue;
        const m = byProv.get(r.provider) ?? new Map();
        bump(m, r.model, r.inp + r.cr + r.cw + r.out);
        byProv.set(r.provider, m);
      }
      for (const r of pending) {
        const m = byProv.get(r.provider);
        const top = m ? [...m.entries()].sort((a, b) => b[1] - a[1])[0][0] : 'unknown';
        r.model = top;
        r.rawModel = top;
      }
    }

    // ---- summary
    const threadsByProvider = counter();
    for (const t of th) bump(threadsByProvider, t.provider);
    const runsByProvider = counter();
    const runsByStatus = counter();
    const runsByModel = counter();
    const runsByProject = counter();
    let runSecs = 0;
    let longest = 0;
    for (const r of runsIn) {
      bump(runsByProvider, r.provider);
      bump(runsByStatus, String(r.status));
      if (r.gen === 'v2') bump(runsByModel, normModel(r.model));
      bump(runsByProject, projOf(r.thread) ?? '(unknown)');
      if (r.start && r.end && r.end > r.start) {
        const s = (r.end - r.start) / 1000;
        if (s < 24 * 3600) runSecs += s;
        if (s > longest) longest = s;
      }
    }
    const created = th.map((t) => t.created);
    const summary = {
      first_thread: created.length ? localDay(Math.min(...created)) : null,
      threads_total: th.length,
      threads_top_level: th.filter((t) => !t.sub).length,
      threads_subagent: th.filter((t) => t.sub).length,
      threads_by_provider: toObj(threadsByProvider),
      runs_total: runsIn.length,
      runs_by_provider: toObj(runsByProvider),
      runs_by_status: toObj(runsByStatus),
      runs_by_model: toObj(runsByModel),
      user_messages_human: prompts.length,
      user_messages_agent_or_automated: agentMsgs,
      assistant_messages: assistantMsgs,
      subagents_spawned: subsV2 + v1Sub,
      subagents_by_provider: toObj(subsByProvider),
      background_shell_tasks: v1Bg,
      tool_calls: toolsV2 + v1Tools,
      tool_calls_breakdown: toolBreakdown,
      compactions: items.get('compaction') ?? 0,
      agent_run_hours: Math.round(runSecs / 360) / 10,
      longest_run_minutes: Math.round(longest / 6) / 10,
    };
    return { summary, prompts, records, activityTs, projRoots, runsByProject };
  } finally {
    v2.close();
    v1?.close();
  }
}
