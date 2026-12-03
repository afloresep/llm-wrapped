// GENERATED from src/economy.mjs by scripts/sync-web.mjs. Do not edit: change the source and re-run.
// The "who talked more" card and the "real-world units" card.
// Pure ESM with no imports: the same file runs in Node and in the browser.
// Reads the full CLI payload, a chat-export payload, or the unpacked share view.

export const WORDS_PER_NOVEL = 80000;
export const WORDS_PER_TOKEN = 0.75; // output tokens -> words
export const CHARS_PER_WORD = 5;
/** A typed prompt's mean length over its median: prompt lengths are skewed, the mean sits above. */
export const MEAN_OVER_MEDIAN = 1.4;
export const SPOTIFY_PREMIUM_USD_PER_MONTH = 11.99;
export const READING_WPM = 250;
export const TYPING_WPM = 60;
export const WAR_AND_PEACE_TOKENS = 750000;
/** Used only when a payload has messages but no lengths at all (an estimate from chat memory). */
export const ASSUMED_MEDIAN_PROMPT_CHARS = 80;
export const ASSUMED_WORDS_PER_REPLY = 250;

const r1 = (x) => Math.round(x * 10) / 10;
/** First argument that is a finite number above zero, else null. Zero means "not recorded" here. */
function positive(...values) {
  for (const v of values) {
    const n = typeof v === 'number' ? v : v == null || v === '' ? NaN : Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}
const int = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
/** 83.7 -> "84", 3.44 -> "3.4": whole numbers once the decimal stops mattering. */
const short = (n) => (n >= 10 ? int(n) : String(r1(n)));
const plural = (n, word) => `${word}${n === 1 || n === '1' ? '' : 's'}`;

function verdict(ratio, medianChars) {
  if (ratio === null) return 'Not enough words on record to call it.';
  if (ratio < 1) return 'You out-talked the machine.';
  if (ratio < 1.5) return 'Close to an even conversation.';
  if (ratio >= 20 && medianChars >= 350) return 'You write essays, it writes libraries.';
  if (ratio >= 100) return 'Short inputs, massive output.';
  if (ratio >= 20) return 'It does most of the talking.';
  if (ratio >= 5) return 'It out-talks you, as designed.';
  return 'It talks more. Not by much.';
}

/**
 * Word economy and real-world units.
 *
 * Human words, first match wins:
 *   1. extraStats.human_words                    exact, counted by the caller
 *   2. web_export.words_typed                    exact, counted from a chat export
 *   3. extraStats.total_human_chars / 5          from an exact character count
 *   4. prompts * (median_chars * 1.4 / 5)        estimate from the median prompt length
 *   5. prompts * (80 * 1.4 / 5)                  no lengths at all: an assumed prompt length
 * AI words, first match wins:
 *   1. extraStats.ai_words                       exact
 *   2. web_export.words_received                 exact, counted from a chat export
 *   3. round(output_tokens * 0.75)               from the output tokens of CLI logs
 *   4. replies * 250                             no tokens and no words: an assumed reply length
 * `human_words_basis` / `ai_words_basis` say which one applied; `*_exact` is true for 1 and 2 only.
 *
 * The payload's own prompts.total_prompt_chars is NOT used for human_words: it includes pasted logs
 * and documents, which nobody typed. It is reported apart as human_words_incl_pastes.
 *
 * @param {object} payload
 * @param {{human_words?: number, total_human_chars?: number, ai_words?: number, list_api_usd?: number,
 *          output_tokens?: number, total_tokens?: number}} [extraStats]
 */
export function computeEconomyAndUnits(payload, extraStats = {}) {
  const p = payload ?? {};
  const x = extraStats ?? {};
  const head = p.headline ?? p.totals ?? {};
  const web = p.web_export ?? p.web ?? null;
  const reflexes = p.reflexes ?? {};

  const prompts = positive(head.human_prompts, p.prompts?.total_human_prompts, web?.user_messages, reflexes.prompts_scanned) ?? 0;
  const replies = positive(web?.assistant_messages) ?? 0;
  const medianChars = positive(reflexes.median_chars, p.prompts?.median_prompt_chars, p.compass?.command?.x?.metrics?.median_prompt_chars, p.compass?.metrics?.median_prompt_chars) ?? 0;
  const outputTokens = positive(x.output_tokens, head.output_tokens) ?? 0;
  const totalTokens = positive(x.total_tokens, head.total_tokens_exact, head.total_tokens) ?? 0;
  const usd = positive(x.list_api_usd, head.est_api_cost_usd, p.cost?.est_api_cost_usd);
  const activeDays = positive(head.active_days, p.time?.active_days) ?? 0;

  // ---- human words
  let humanWords = 0;
  let humanBasis = 'none';
  const perPrompt = (chars) => (chars * MEAN_OVER_MEDIAN) / CHARS_PER_WORD;
  if (positive(x.human_words)) [humanWords, humanBasis] = [positive(x.human_words), 'exact'];
  else if (positive(web?.words_typed)) [humanWords, humanBasis] = [positive(web.words_typed), 'exact'];
  else if (positive(x.total_human_chars)) [humanWords, humanBasis] = [positive(x.total_human_chars) / CHARS_PER_WORD, 'chars'];
  else if (prompts && medianChars) [humanWords, humanBasis] = [prompts * perPrompt(medianChars), 'median_estimate'];
  else if (prompts) [humanWords, humanBasis] = [prompts * perPrompt(ASSUMED_MEDIAN_PROMPT_CHARS), 'assumed_prompt_length'];
  humanWords = Math.round(humanWords);

  // ---- AI words
  let aiWords = 0;
  let aiBasis = 'none';
  if (positive(x.ai_words)) [aiWords, aiBasis] = [positive(x.ai_words), 'exact'];
  else if (positive(web?.words_received)) [aiWords, aiBasis] = [positive(web.words_received), 'exact'];
  else if (outputTokens) [aiWords, aiBasis] = [outputTokens * WORDS_PER_TOKEN, 'output_tokens'];
  else if (replies || prompts) [aiWords, aiBasis] = [(replies || prompts) * ASSUMED_WORDS_PER_REPLY, 'assumed_reply_length'];
  aiWords = Math.round(aiWords);

  const rawRatio = humanWords > 0 && aiWords > 0 ? aiWords / humanWords : null;
  const ratio = rawRatio === null ? null : rawRatio >= 10 ? Math.round(rawRatio) : r1(rawRatio);
  const aiNovels = aiWords / WORDS_PER_NOVEL;
  const totalChars = positive(p.prompts?.total_prompt_chars);

  const word_economy = {
    human_words: humanWords,
    human_words_basis: humanBasis,
    human_words_exact: humanBasis === 'exact',
    ai_words: aiWords,
    ai_words_basis: aiBasis,
    ai_words_exact: aiBasis === 'exact',
    is_estimate: humanBasis !== 'exact' || aiBasis !== 'exact',
    ratio_ai_to_human: ratio,
    ratio_label: ratio === null ? null : `1 : ${ratio >= 10 ? int(ratio) : ratio}`,
    human_novels: r1(humanWords / WORDS_PER_NOVEL),
    ai_novels: aiNovels >= 100 ? Math.round(aiNovels) : r1(aiNovels),
    ai_words_per_prompt: prompts ? Math.round(aiWords / prompts) : null,
    human_words_per_prompt: prompts ? r1(humanWords / prompts) : null,
    prompts_total: prompts,
    median_prompt_chars: medianChars,
    longest_prompt_chars: positive(reflexes.max_chars, p.prompts?.longest_prompt_chars) ?? 0,
    human_words_incl_pastes: totalChars ? Math.round(totalChars / CHARS_PER_WORD) : null,
    verdict: verdict(rawRatio, medianChars),
    method: {
      human_words: {
        exact: 'counted word by word',
        chars: `characters typed / ${CHARS_PER_WORD}`,
        median_estimate: `prompts x median prompt characters x ${MEAN_OVER_MEDIAN} / ${CHARS_PER_WORD}`,
        assumed_prompt_length: `prompts x an assumed ${ASSUMED_MEDIAN_PROMPT_CHARS}-character prompt x ${MEAN_OVER_MEDIAN} / ${CHARS_PER_WORD}`,
        none: 'no prompts on record',
      }[humanBasis],
      ai_words: {
        exact: 'counted word by word',
        output_tokens: `output tokens x ${WORDS_PER_TOKEN}`,
        assumed_reply_length: `replies x an assumed ${ASSUMED_WORDS_PER_REPLY} words`,
        none: 'no replies on record',
      }[aiBasis],
    },
  };

  // ---- real-world units
  const months = usd === null ? null : usd / SPOTIFY_PREMIUM_USD_PER_MONTH;
  const readingHours = aiWords / (READING_WPM * 60);
  const typingHours = humanWords / (TYPING_WPM * 60);
  const messagesTotal = prompts + replies;
  const real_world_units = {
    // 'tokens' = CLI logs with tokens and a list price; 'words' = a chat export or an estimate
    mode: totalTokens || usd !== null ? 'tokens' : 'words',
    list_api_usd: usd,
    spotify_premium_months: months === null ? null : Math.round(months),
    spotify_premium_years: months === null ? null : r1(months / 12),
    reading_days_nonstop: r1(readingHours / 24),
    reading_hours_nonstop: r1(readingHours),
    typing_hours: r1(typingHours),
    war_and_peace_full: totalTokens ? Math.round(totalTokens / WAR_AND_PEACE_TOKENS) : null,
    war_and_peace_output: outputTokens ? Math.round(outputTokens / WAR_AND_PEACE_TOKENS) : null,
    ai_novels: word_economy.ai_novels,
    messages: {
      human: prompts,
      ai: replies || null,
      total: messagesTotal,
      per_active_day: activeDays ? r1(messagesTotal / activeDays) : null,
    },
    units: [],
    assumptions: {
      spotify_premium_usd_per_month: SPOTIFY_PREMIUM_USD_PER_MONTH,
      reading_wpm: READING_WPM,
      typing_wpm: TYPING_WPM,
      war_and_peace_tokens: WAR_AND_PEACE_TOKENS,
      words_per_novel: WORDS_PER_NOVEL,
    },
  };

  // Display-ready lines, best first. Money and token units drop out when a payload has neither,
  // and the word, reading, typing and message units take their place.
  const units = real_world_units.units;
  const add = (key, value, unit, text) => units.push({ key, value, unit, text });
  if (months !== null && months >= 1) {
    if (months >= 12) add('spotify', real_world_units.spotify_premium_years, 'years', `${short(months / 12)} ${plural(short(months / 12), 'year')} of Spotify Premium`);
    else add('spotify', Math.round(months), 'months', `${Math.round(months)} ${plural(Math.round(months), 'month')} of Spotify Premium`);
  }
  if (readingHours >= 48) add('reading', real_world_units.reading_days_nonstop, 'days', `${short(readingHours / 24)} days of nonstop reading`);
  else if (readingHours >= 0.1) add('reading', real_world_units.reading_hours_nonstop, 'hours', `${short(readingHours)} ${plural(short(readingHours), 'hour')} of nonstop reading`);
  if (typingHours >= 0.1) add('typing', real_world_units.typing_hours, 'hours', `${short(typingHours)} ${plural(short(typingHours), 'hour')} of pure typing`);
  if (real_world_units.war_and_peace_full) add('war_and_peace', real_world_units.war_and_peace_full, 'copies', `War and Peace, ${int(real_world_units.war_and_peace_full)} times over`);
  if (aiNovels >= 0.1) add('novels', word_economy.ai_novels, 'novels', `${short(aiNovels)} ${plural(short(aiNovels), 'novel')} written back to you`);
  if (messagesTotal) add('messages', messagesTotal, 'messages', `${int(messagesTotal)} ${plural(messagesTotal, 'message')} sent${replies ? ' and received' : ''}`);

  return { word_economy, real_world_units };
}
