// Interactive terminal prompts for `npx llm-wrapped`. Only loaded when stdin and stdout are TTYs
// and neither --json, --roast-prompt, --no-prompt nor CI is set. Zero network calls unless the
// user explicitly confirms the opt-in Community Matrix prompt at the end.
import { createInterface } from 'node:readline/promises';
import { randomBytes } from 'node:crypto';
import { buildSubmission, matrixHandle } from '../web/src/matrix.js';
import { MATRIX_API } from '../web/src/matrix-config.js';

const MATRIX_ORIGIN = 'https://wrapped.afloresep.com';

async function ask(question, { input = process.stdin, output = process.stdout } = {}) {
  const rl = createInterface({ input, output });
  try {
    return (await rl.question(question)).trim();
  } catch {
    return null;
  } finally {
    rl.close();
  }
}

/**
 * Ask once at startup for an optional X/GitHub handle to print on the cards.
 * Empty input (Enter) skips cleanly; invalid handles warn and continue without one.
 */
export async function promptHandle({ input = process.stdin, output = process.stdout, cleanHandle, bold = (s) => s, dim = (s) => s } = {}) {
  output.write(`\n${bold('  LLM WRAPPED')}\n`);
  const raw = await ask(`  X handle for your cards ${dim('(Enter to skip)')}: `, { input, output });
  if (!raw) return null;
  const cleaned = cleanHandle(raw);
  if (!cleaned) {
    output.write(`${dim(`  skipping handle "${raw}" (letters, digits, _ . -, up to 30 chars)`)}\n`);
    return null;
  }
  return cleaned;
}

/** Append &view=matrix to a #d=... link so opening it lands straight on the Community Matrix. */
export function matrixViewLink(link) {
  if (typeof link !== 'string' || !link.includes('#d=')) return `${MATRIX_ORIGIN}/#matrix`;
  return link.includes('view=matrix') ? link : `${link}&view=matrix`;
}

/**
 * Opt-in prompt shown after the local scan + Privacy Audit + Share link.
 * Sends nothing unless the user explicitly enters y/yes or a/anon.
 */
export async function promptMatrixShare({
  input = process.stdin,
  output = process.stdout,
  view,
  handle = null,
  link = `${MATRIX_ORIGIN}/`,
  apiBase = MATRIX_API,
  fetch: fetchImpl = globalThis.fetch,
  bold = (s) => s,
  dim = (s) => s,
  green = (s) => s,
} = {}) {
  const base = String(apiBase ?? '').trim().replace(/\/+$/, '');
  if (!base || !view?.compass) return { submitted: false };

  const validHandle = handle ? matrixHandle(handle) : null;
  const year = view.year ?? new Date().getFullYear();

  output.write(`${bold('  COMMUNITY MATRIX')} ${dim('(opt-in · ~445 bytes of summary numbers, no prompts or paths)')}\n`);
  const choices = validHandle
    ? `  Plot your dot on the ${year} Community Matrix? ${bold('[y]')} Yes, as ${validHandle} · ${bold('[a]')} Anonymous · ${bold('[N]')} No, stay local: `
    : `  Plot your dot on the ${year} Community Matrix? ${bold('[y]')} Yes, anonymous · ${bold('[N]')} No, stay local: `;
  const ans = await ask(choices, { input, output });
  if (!ans || !/^(y|yes|a|anon|anonymous)$/i.test(ans)) {
    output.write(`${dim('  kept 100% local (0 bytes uploaded).')}\n\n`);
    return { submitted: false };
  }

  const anonymous = !validHandle || /^a/i.test(ans);
  const clientId = randomBytes(16).toString('hex');
  const payload = buildSubmission(view, { handle: validHandle, anonymous, clientId, year });
  try {
    const res = await fetchImpl(`${base}/api/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: MATRIX_ORIGIN },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      const code = data?.error ? ` (${data.error})` : ` (HTTP ${res.status})`;
      output.write(`${dim(`  could not plot right now${code} — you can still click "Plot me on the Matrix" in the link above.`)}\n\n`);
      return { submitted: false, error: data?.error ?? `http_${res.status}` };
    }
    const who = anonymous ? 'anonymously' : `as ${payload.handle}`;
    output.write(`  ${green('✓')} plotted on the ${year} Community Matrix (${who})\n`);
    output.write(`  ${matrixViewLink(link)}\n\n`);
    return { submitted: true, anonymous, id: data.id, handle: payload.handle };
  } catch {
    output.write(`${dim('  could not reach the Community Matrix right now — you can still click "Plot me on the Matrix" in the link above.')}\n\n`);
    return { submitted: false, error: 'network_error' };
  }
}
