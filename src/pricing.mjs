// List-price cost model. Works offline from the bundled snapshot (pricing-data.mjs), then from a
// small hand-verified table for models the snapshot does not carry yet, then from T3 Code's
// usage-model-rates.json when present.
import { join } from 'node:path';
import { PRICING, PRICING_SNAPSHOT_DATE } from './pricing-data.mjs';

const ZERO = { inp: 0, out: 0, cr: 0, cw: 0, cw1h: 0 };
const LOCAL_MODEL = /ollama|qwen|llama|lmstudio|:\d+b\b|local/i;

/**
 * List prices checked by hand for models the generated snapshot does not carry, USD per 1M tokens:
 * [input, output, cache_read, cache_write_5m]. Kept outside pricing-data.mjs so regenerating the
 * snapshot never drops them.
 *   glm-5.3-flash  https://docs.z.ai/guides/overview/pricing  (checked 2026-12-04)
 * The DeepSeek V4 models Pi reports are already in the snapshot at the same published prices
 * (deepseek-v4-flash 0.30/1.20/0.006, deepseek-v4-pro 1.32/3.96/0.044, checked 2026-12-04).
 */
const VERIFIED_PRICES = {
  'glm-5.3-flash': [0.15, 0.5, 0.03, 0],
};

/** Agent CLIs spell model ids their own way: only aliases we can name exactly, never fuzzy matches. */
const MODEL_ALIAS = {
  'glm5.3-flash': 'glm-5.3-flash',
};

function fromSnapshot(row) {
  const [inp, out, cr, cw, cw1h] = row;
  const perTok = (x) => x / 1e6;
  const write = cw ?? inp * 1.25;
  return {
    inp: perTok(inp),
    out: perTok(out),
    cr: perTok(cr ?? inp * 0.1),
    cw: perTok(write),
    cw1h: perTok(cw1h ?? write),
  };
}

function fromLiteLLM(e) {
  const inp = e.input_cost_per_token || 0;
  const write = e.cache_creation_input_token_cost ?? inp * 1.25;
  return {
    inp,
    out: e.output_cost_per_token || 0,
    cr: e.cache_read_input_token_cost ?? inp * 0.1,
    cw: write,
    cw1h: e.cache_creation_input_token_cost_above_1hr ?? write,
  };
}

/**
 * @param {object|null} guard  fsguard instance; pass null for snapshot-only pricing.
 */
export function createPricing(guard = null) {
  const cache = new Map();
  const fallbacks = {};
  let enrichment; // undefined = not loaded yet, null = unavailable

  function loadEnrichment() {
    if (enrichment !== undefined) return enrichment;
    enrichment = null;
    if (guard) {
      const doc = guard.readJson(join(guard.home, '.t3', 'userdata', 'usage-model-rates.json'), 'pricing');
      if (doc) enrichment = doc.document ?? doc;
    }
    return enrichment;
  }

  /** Per-token USD rates for a model id (any "provider/model" prefix and date suffix are ignored). */
  function rateFor(model) {
    if (cache.has(model)) return cache.get(model);
    const bare = String(model).split('/').pop();
    const undated = bare.replace(/-20\d{6}$/, '');
    const alias = MODEL_ALIAS[undated] ?? MODEL_ALIAS[bare] ?? null;
    let rate = null;
    let note = null;
    for (const key of [bare, undated, alias]) {
      if (!key) continue;
      if (PRICING[key]) {
        rate = fromSnapshot(PRICING[key]);
        break;
      }
      if (VERIFIED_PRICES[key]) {
        rate = fromSnapshot(VERIFIED_PRICES[key]);
        note = 'priced from the verified list-price table (not in the bundled snapshot)';
        break;
      }
    }
    if (!rate && LOCAL_MODEL.test(model)) {
      rate = ZERO;
      note = 'local model: no API price, costed at $0';
    }
    if (!rate) {
      const doc = loadEnrichment();
      const key = doc && [model, bare, undated, alias, `gemini/${bare}`].filter(Boolean).find((k) => doc[k] && typeof doc[k] === 'object');
      if (key) {
        rate = fromLiteLLM(doc[key]);
        note = 'priced from the local T3 Code rate table (not in the bundled snapshot)';
      }
    }
    if (!rate) {
      rate = ZERO;
      note = 'no list price found: costed at $0';
    }
    if (note) fallbacks[undated] = note;
    cache.set(model, rate);
    return rate;
  }

  /** `cw` is all cache-creation tokens; `cw1h` the part written with a 1-hour TTL. */
  function costOf(model, inp, cr, cw, out, cw1h = 0) {
    const r = rateFor(model);
    const cw5 = Math.max(cw - cw1h, 0);
    return inp * r.inp + cr * r.cr + cw5 * r.cw + cw1h * r.cw1h + out * r.out;
  }

  return { rateFor, costOf, fallbacks, snapshotDate: PRICING_SNAPSHOT_DATE };
}
