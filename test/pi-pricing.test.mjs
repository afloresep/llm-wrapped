import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createPricing } from '../src/pricing.mjs';
import { PRICING } from '../src/pricing-data.mjs';

const usd = (x) => Number(x.toFixed(9));

test('pricing: the models Pi reports are priced, not silently free', () => {
  const pricing = createPricing(null);

  // Already in the bundled snapshot, at the published DeepSeek list prices (2026-12-04):
  // 0.30 / 1.20 / 0.006 per 1M input / output / cached input.
  const flash = pricing.rateFor('deepseek-v4-flash');
  assert.equal(usd(flash.inp * 1e6), 0.3);
  assert.equal(usd(flash.out * 1e6), 1.2);
  assert.equal(usd(flash.cr * 1e6), 0.006);
  assert.equal(pricing.fallbacks['deepseek-v4-flash'], undefined, 'snapshot entries carry no fallback note');

  // A provider prefix from the log never changes the price.
  assert.deepEqual(pricing.rateFor('nan/deepseek-v4-pro'), pricing.rateFor('deepseek-v4-pro'));
  assert.equal(usd(pricing.costOf('deepseek-v4-pro', 1e6, 0, 0, 0)), 1.32);
  assert.equal(usd(pricing.costOf('deepseek-v4-pro', 0, 0, 0, 1e6)), 3.96);

  // GLM 5.3 Flash is not in the snapshot yet: it comes from the hand-verified table,
  // and Pi's spelling (no dash) resolves through the explicit alias.
  const aliased = pricing.rateFor('glm5.3-flash');
  assert.deepEqual(aliased, pricing.rateFor('glm-5.3-flash'));
  assert.equal(usd(pricing.costOf('glm5.3-flash', 1e6, 0, 0, 0)), 0.15);
  assert.equal(usd(pricing.costOf('glm5.3-flash', 0, 0, 0, 1e6)), 0.5);
  assert.match(pricing.fallbacks['glm-5.3-flash'], /verified list-price table/);
});

test('pricing: a model nobody priced still costs $0 and says so', () => {
  const pricing = createPricing(null);
  assert.equal(pricing.costOf('acme-unlisted-model', 1e6, 0, 0, 1e6), 0);
  assert.match(pricing.fallbacks['acme-unlisted-model'], /no list price found/);
});

test('pricing: the bundled snapshot still wins where it has an entry', () => {
  const pricing = createPricing(null);
  const known = Object.keys(PRICING).find((k) => k !== 'glm-5.3-flash' && k !== 'deepseek-v4-flash');
  assert.ok(known, 'the snapshot has entries');
  const [inp] = PRICING[known];
  assert.equal(usd(pricing.rateFor(known).inp * 1e6), inp);
  assert.equal(pricing.fallbacks[known], undefined);
});
