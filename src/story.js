// Story mode extras: the commentary beside each card and the three guess-first quizzes.
// Pure functions of the decoded share (`view`): no DOM, no state, so the same text is tested in Node.
// None of this is part of a card. The exported PNGs are rendered from cards.js alone.
import { COMPASSES, COMPASS_KEYS, tok, talkOf, ratioOf, duration } from './cards.js';
import { computeRhythmFromPayload } from './core/rhythm.js';
import { computeEconomyAndUnits } from './core/economy.js';
import { computeAwards } from './core/awards.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const int = (n) => Math.round(n ?? 0).toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => (n === 1 ? one : many);
const b = (html) => `<b>${html}</b>`;
const count = (n, one, many) => `${int(n)} ${plural(n, one, many)}`;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT_MONTHS = MONTHS.map((m) => m.slice(0, 3));
const fullDate = (iso) => `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}`;
const clock = (h) => `${String(h).padStart(2, '0')}:00`;
const signed = (n) => `${n < 0 ? '−' : '+'}${Math.abs(n).toFixed(1)}`;
const quadrantOf = (pt) => `${pt.y >= 0 ? 'top' : 'bottom'}-${pt.x < 0 ? 'left' : 'right'}`;
const isEst = (v) => !!(v.web && v.is_memory_estimate);
const peakHourOf = (v) => {
  const hours = v.peak_chaos.hourly_prompts_local ?? [];
  const max = Math.max(...hours, 0);
  return max > 0 ? hours.indexOf(max) : null;
};
const NUMBER_WORDS = [null, null, 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

// ───────────────────────────── commentary ─────────────────────────────
function receiptNote(v) {
  const T = v.totals, web = v.web;
  if (isEst(v)) return `${b(esc(web.source))} puts you at about ${b(count(web.messages, 'message'))} on ${b(count(T.active_days, 'day'))}. These are its estimates from memory, not a log.`;
  if (web) return `You and ${esc(web.source)} traded ${b(count(web.messages, 'message'))} across ${b(count(web.conversations, 'conversation'))}. You typed ${b(`${int(web.words_typed)} words`)} and got ${b(int(web.words_received))} back.`;
  const work = T.tool_calls > 0 ? `your agents made ${b(count(T.tool_calls, 'tool call'))}` : `you went through ${b(`${tok(T.total_tokens)} tokens`)}`;
  return `Across ${b(count(T.providers, 'provider'))} and ${b(count(T.sessions, 'session'))}, ${work}. List API value works out to ${b(`$${int(T.est_api_cost_usd)}`)}.`;
}

function erasNote(v) {
  const T = v.totals, web = v.web, top = v.models[0];
  if (isEst(v)) {
    const parts = [];
    if (top) parts.push(`By its own estimate, ${b(esc(top.display_name))} handled ${b(`${Math.round(top.share_pct)}%`)} of your chats.`);
    if (web.topics[0]) parts.push(`Your most frequent topic: ${b(esc(web.topics[0]))}.`);
    return parts.join(' ') || `No model names or topics came back, so this card keeps to the message count.`;
  }
  const value = (m) => (web ? m.messages : m.total_tokens);
  const peak = v.eras.months.reduce((a, m) => (value(m) > value(a) ? m : a), v.eras.months[0]);
  const peakName = MONTHS[SHORT_MONTHS.indexOf(peak.label)] ?? peak.label;
  if (web) {
    const busiest = `Your busiest month was ${b(peakName)}, with ${b(count(peak.messages, 'message'))}.`;
    return top ? `Your most-used model was ${b(esc(top.display_name))}, behind ${b(`${Math.round(top.share_pct)}%`)} of the replies. ${busiest}` : `${busiest} This export names no models, so the chart shows volume only.`;
  }
  if (!top) return `Your busiest month was ${b(peakName)}, with ${b(`${tok(peak.total_tokens)} tokens`)}.`;
  const lead = `Your most-used model was ${b(esc(top.display_name))} (${tok(top.total_tokens)} tokens, ${top.share_pct.toFixed(1)}%)`;
  const chapters = v.eras.chapters;
  const last = chapters.at(-1);
  const lastName = last?.title.replace(/\s+Era$/i, '') ?? '';
  const sameModel = lastName && top.display_name.toLowerCase().includes(lastName.toLowerCase());
  if (chapters.length > 1 && !sameModel) return `${lead}, until ${b(/^multi-engine$/i.test(lastName) ? 'a multi-engine mix' : esc(lastName))} took over in ${MONTHS[last.start_month - 1]}.`;
  if (chapters.length > 1) return `${lead}. It took the lead in ${MONTHS[last.start_month - 1]} and kept it.`;
  return `${lead}. You tried ${b(count(T.models_used, 'model'))} in all.`;
}

function reflexNote(v) {
  const rf = v.reflexes, web = v.web;
  const top = rf?.top_command ?? null;
  const median = rf?.median_chars ?? v.compass.metrics.median_prompt_chars;
  if (isEst(v)) {
    const typical = median ? `Your typical message runs ${b(count(median, 'character'))}.` : `It gave no typical message length, so this card keeps to what it did say.`;
    return top ? `${esc(web.source)} remembers ${b(`“${esc(top.phrase)}”`)} as your whole message about ${b(count(top.count, 'time'))}. ${typical}` : typical;
  }
  const pct = rf?.short_prompts_pct ?? 0;
  const n = pct > 0 ? Math.round(100 / pct) : 0;
  let short = '';
  if (pct >= 45) short = `About half of your prompts were three words or fewer.`;
  else if (NUMBER_WORDS[n]) short = `One in ${NUMBER_WORDS[n]} prompts was three words or fewer.`;
  else if (pct > 0) short = `${pct}% of your prompts were three words or fewer.`;
  const first = top
    ? `You typed ${b(`“${esc(top.phrase)}”`)} as your entire prompt ${b(count(top.count, 'time'))}.`
    : `Your median prompt ran ${b(count(median, 'character'))}.`;
  return short ? `${first} ${short}` : first;
}

function talkNote(v) {
  const t = talkOf(v);
  const ratio = ratioOf(v);
  const [hi, lo] = ratio.politeLeads ? [t.polite_prompts, t.impatient_prompts] : [t.impatient_prompts, t.polite_prompts];
  const [kind, other] = ratio.politeLeads ? ['polite', 'impatient'] : ['impatient', 'polite'];
  const times = Math.round(hi / Math.max(lo, 1));
  let first;
  if (!hi && !lo) first = `No polite prompts and no impatient ones`;
  else if (!lo) first = `You sent ${b(count(hi, `${kind} prompt`))} and not a single ${other} one`;
  else if (times <= 1) first = `Polite and impatient prompts came out about even, ${b(`${int(t.polite_prompts)} to ${int(t.impatient_prompts)}`)}`;
  else first = `You sent ${b(count(times, `${kind} prompt`))} for every ${other} one`;
  const jar = v.swear_jar;
  const total = jar?.total_occurrences ?? 0;
  const word = total >= 50 && jar.top_strong_word?.count >= 10 ? jar.top_strong_word : jar?.top_word;
  if (!total) return `${first}, ${isEst(v) ? 'with no swearing that it remembers' : 'and never swore once'}.`;
  if (word) return `${first}, and ${b(`“${esc(word.word)}”`)} came up ${word.count === 1 ? 'once' : `${int(word.count)} times`}.`;
  return `${first}, with ${count(total, 'swear')} along the way.`;
}

function peakNote(v) {
  const pk = v.peak_chaos, T = v.totals;
  if (isEst(v)) {
    const hour = peakHourOf(v);
    return `You showed up on about ${b(count(T.active_days, 'day'))}${hour == null ? '' : `, most often around ${b(clock(hour))}`}. ${b(`${Math.round(pk.night_owl_pct_22_06 ?? 0)}%`)} of your messages went out between 22:00 and 06:00.`;
  }
  const st = pk.longest_streak;
  const streak = st?.days > 1 ? ` Your longest continuous stretch ran ${b(`${st.days} days`)} straight.` : '';
  if ((pk.night_owl_pct_00_05 ?? 0) >= 20) return `${b(`${Math.round(pk.night_owl_pct_00_05)}%`)} of your prompts landed between midnight and 5 AM.${streak}`;
  const bd = pk.busiest_token_day, pd = pk.busiest_prompt_day;
  if (bd) return `${fullDate(bd.date)} alone accounted for ${b(`${bd.pct_of_year.toFixed(1)}%`)} of your year.${streak}`;
  if (pd) return `${fullDate(pd.date)} was your busiest day, with ${b(count(pd.prompts, 'prompt'))}.${streak}`;
  return `${b(count(T.active_days, 'active day'))} this year.${streak}`;
}

const words = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e5 ? `${Math.round(n / 1e3)}K` : int(n));
const BAND_PHRASE = { morning: 'before noon', afternoon: 'between noon and 6 PM', evening: 'between 6 PM and midnight', night: 'after midnight' };

function rhythmNote(v) {
  if (isEst(v)) {
    const hour = peakHourOf(v);
    const night = `${b(`${Math.round(v.peak_chaos.night_owl_pct_22_06 ?? 0)}%`)} of your messages went out between 22:00 and 06:00.`;
    return `${hour == null ? 'No peak hour came back.' : `You mostly show up around ${b(clock(hour))}.`} ${night} ${esc(v.web.source)} remembers the hour, not the weekday.`;
  }
  const rh = computeRhythmFromPayload(v);
  const of = rh.unit === 'active_days' ? 'active days' : 'prompts';
  const parts = [];
  if (rh.busiest_weekday) parts.push(`${b(rh.busiest_weekday.name)} is your busiest day, with ${b(`${rh.busiest_weekday.share_pct}%`)} of your ${of}.`);
  if (rh.weekend_pct != null) {
    const w = b(`${rh.weekend_pct}%`);
    parts.push(rh.weekend_pct >= 33 ? `Weekends took ${w}, more than their two sevenths.` : rh.weekend_pct < 12 ? `Weekends got ${w}. Somebody has hobbies.` : `Weekends still took ${w}.`);
  }
  if (rh.top_band) parts.push(`${b(`${rh.time_bands[rh.top_band].pct}%`)} of your prompts landed ${BAND_PHRASE[rh.top_band]}.`);
  return parts.join(' ') || 'This link carries no timestamps, so there is no clock to draw.';
}

function economyNote(v) {
  const { word_economy: we } = computeEconomyAndUnits(v);
  const counted = we.ratio_ai_to_human != null && we.ai_words_basis !== 'assumed_reply_length' && we.human_words_basis !== 'assumed_prompt_length';
  if (!counted) {
    const lead = `Nobody counted the words, so this card stays with the messages: ${isEst(v) ? 'about ' : ''}${b(int(we.prompts_total))} from you.`;
    return we.human_words_basis === 'median_estimate'
      ? `${lead} At your typical ${b(count(we.median_prompt_chars, 'character'))}, that is roughly ${b(`${words(we.human_words)} words`)} typed.`
      : `${lead} No typical length came back either, so there is nothing to weigh.`;
  }
  const typed = `You typed ${we.human_words_exact ? '' : 'about '}${b(`${words(we.human_words)} words`)}.`;
  const who = v.web ? esc(v.web.source) : 'The models';
  if (we.ratio_ai_to_human < 1) return `${typed} ${who} wrote ${b(words(we.ai_words))} back. You out-talked the machine, which takes effort.`;
  const back = `${who} wrote ${b(words(we.ai_words))} back, which is ${b(`${we.ratio_ai_to_human >= 10 ? int(we.ratio_ai_to_human) : we.ratio_ai_to_human} words`)} for every one of yours.`;
  return we.longest_prompt_chars ? `${typed} ${back} Your longest single prompt ran ${b(count(we.longest_prompt_chars, 'character'))}.` : `${typed} ${back}`;
}

function unitsNote(v) {
  const { word_economy: we, real_world_units: ru } = computeEconomyAndUnits(v);
  const readable = we.ai_words > 0 && we.ai_words_basis !== 'assumed_reply_length';
  const reading = readable ? duration(we.ai_words / 15000)?.join(' ') : null; // 250 words a minute
  const typed = we.human_words > 0 && we.human_words_basis !== 'assumed_prompt_length' ? duration(we.human_words / 3600)?.join(' ') : null; // 60 words a minute
  const months = ru.spotify_premium_months;
  if (months != null && months >= 1) {
    const years = months / 12;
    const span = months >= 12 ? `${years >= 10 ? int(years) : Math.round(years * 10) / 10} ${years === 1 ? 'year' : 'years'}` : count(months, 'month');
    return `At list API prices your year comes to ${b(`$${int(ru.list_api_usd)}`)}, or ${b(span)} of Spotify Premium.${reading ? ` Reading everything the models wrote back would take ${b(reading)} without sleep.` : ''}`;
  }
  if (reading) {
    const typing = typed ? ` Typing your side took ${we.human_words_exact ? '' : 'about '}${b(typed)} at 60 words a minute.` : '';
    return `Reading everything ${v.web ? esc(v.web.source) : 'the models'} wrote back would take ${b(reading)} without a break.${typing}`;
  }
  const perDay = ru.messages.per_active_day;
  return `No tokens and no word counts here, so the scale is messages: ${isEst(v) ? 'about ' : ''}${b(int(ru.messages.human))}${perDay != null ? `, or ${b(String(perDay >= 10 ? Math.round(perDay) : perDay))} per active day` : ''}.`;
}

function awardsNote(v) {
  const aw = computeAwards(v);
  const top = aw.awards[0];
  if (!aw.earned_count) return `None of the ${aw.pool_size} awards unlocked this year. These four are the ones you came closest to.`;
  return `You unlocked ${b(`${aw.earned_count} of ${aw.pool_size}`)} awards. The top one is ${b(esc(top.title))}: ${esc(top.detail)}. Nobody voted. The numbers did.`;
}

function compassNote(v, key) {
  const c = v.compass[key];
  const T = v.totals, m = v.compass.metrics;
  const name = b(esc(c.archetype));
  const others = COMPASS_KEYS.filter((k) => k !== key).map((k) => COMPASSES[k].title);
  const toggle = `Use the toggle below for your ${others[0]} and ${others[1]} compasses.`;
  if (isEst(v) && key !== 'stack') return `${esc(v.web.source)} placed you at ${signed(c.x)}, ${signed(c.y)} from memory, which lands in ${name}. ${toggle}`;
  let why;
  if (key === 'command') {
    const ratio = ratioOf(v);
    const length = m.median_prompt_chars <= 120 ? 'Short prompts' : m.median_prompt_chars >= 400 ? 'Long prompts' : `${int(m.median_prompt_chars)}-character prompts`;
    const swarm = T.subagents_spawned > 0 ? ` plus ${b(count(T.subagents_spawned, 'subagent'))}` : '';
    const depth = Math.min(Math.abs(c.x), Math.abs(c.y));
    const where = depth >= 3 ? 'firmly in' : depth < 1.5 ? 'just inside' : 'in';
    why = `${length}${swarm} and a ${ratio.text} ${ratio.politeLeads ? 'polite' : 'impatient'} ratio put you ${where} ${name}.`;
  } else if (key === 'vibe') {
    const hits = m.science_systems_prompts + m.saas_product_prompts;
    const sci = hits ? Math.round((100 * m.science_systems_prompts) / hits) : null;
    const topic = sci == null ? 'A mixed bag of topics' : sci >= 50 ? `${sci}% science and systems talk` : `${100 - sci}% product talk`;
    const volume = v.web ? count(v.web.messages, 'message') : `${tok(T.total_tokens)} tokens`;
    why = `${topic} and ${b(volume)} land you in ${name}.`;
  } else {
    why = T.models_used > 0
      ? `${b(count(T.models_used, 'model'))} across ${count(T.providers, 'provider')} make you a ${name}.`
      : `One source and no model names make you a ${name}.`;
  }
  return `${why} ${toggle}`;
}

function oddsNote(v) {
  const pct = v.survival_odds.odds_pct;
  const mood = pct >= 70 ? 'Probably spared.' : pct >= 40 ? 'Not doomed, not safe.' : 'The machines kept notes.';
  const lead = `${b(`${pct}%`)}. ${mood}`;
  if (isEst(v)) return v.agent ? `${lead} The roast is ${esc(v.web.source)}'s own, written from what it remembers of you.` : `${lead} This roast is computed from the estimates, since the reply came without one.`;
  if (v.agent) return `${lead} That roast came from your own agent and travels in the link.`;
  return `${lead} Want a sharper roast? Copy the roast prompt below and hand it to your own agent. It carries numbers only.`;
}

const summaryNote = () => `Everything on one card, sized 4:5 for X. Switch light or dark, pick a compass, then download a crisp 2× PNG.`;

/**
 * Two or three sentences for one slide, as HTML (only <b> tags; every value is escaped).
 * @param {string} id       a CARDS[].id
 * @param {object} view     unpackShare(...) output
 * @param {{compass?: 'command'|'vibe'|'stack'}} [options]
 */
export function commentary(id, view, { compass = 'command' } = {}) {
  const key = COMPASS_KEYS.includes(compass) ? compass : 'command';
  switch (id) {
    case 'receipt': return receiptNote(view);
    case 'eras': return erasNote(view);
    case 'reflexes': return reflexNote(view);
    case 'talk': return talkNote(view);
    case 'peak': return peakNote(view);
    case 'rhythm': return rhythmNote(view);
    case 'economy': return economyNote(view);
    case 'units': return unitsNote(view);
    case 'compass': return compassNote(view, key);
    case 'awards': return awardsNote(view);
    case 'odds': return oddsNote(view);
    case 'summary': return summaryNote();
    default: return '';
  }
}

// ───────────────────────────── quizzes ─────────────────────────────
export const QUIZ_CARDS = ['eras', 'talk', 'compass'];
const TONES = [
  { value: 'polite', label: 'Very polite', short: 'Very polite' },
  { value: 'even', label: 'Roughly even', short: 'Roughly even' },
  { value: 'impatient', label: 'Impatient (5:1+)', short: 'Impatient' },
  { value: 'boss', label: 'Full boss (15:1+)', short: 'Full boss' },
];
/** Which of the four tones the real counts are: impatient per polite prompt, 15+ boss, 5+ impatient, under 0.8 polite. */
function toneOf(v) {
  const t = talkOf(v);
  if (!t.polite_prompts && !t.impatient_prompts) return null;
  const r = t.impatient_prompts / Math.max(t.polite_prompts, 1);
  if (t.polite_prompts === 0 || r >= 15) return 'boss';
  if (r >= 5) return 'impatient';
  return r < 0.8 ? 'polite' : 'even';
}

/**
 * The guess-first question shown before a card, or null when this card has none for this data
 * (no real model count in a chat export, no tone without any polite or impatient prompt).
 */
export function quizFor(id, view) {
  if (id === 'eras') {
    const actual = view.totals.models_used;
    if (isEst(view) || !(actual >= 1)) return null;
    return { id, kind: 'range', prompt: `Dozens of AI models shipped in ${view.year}. How many distinct models did you actually use?`, min: 1, max: Math.max(40, actual + 15), start: 8, unit: 'models' };
  }
  if (id === 'talk') {
    if (!toneOf(view)) return null;
    return { id, kind: 'choice', prompt: 'How polite were you to the machine this year?', options: TONES.map(({ value, label }) => ({ value, label })) };
  }
  if (id === 'compass') {
    const def = COMPASSES.command;
    return { id, kind: 'quadrant', prompt: 'Where did you land? Tap a quadrant to guess.', labels: def.labels, options: Object.entries(def.quadrants).map(([value, label]) => ({ value, label })) };
  }
  return null;
}

/**
 * How a guess compares with the data: { hit, badge, text } (text is HTML with <b> only), or null for a guess that is not one.
 */
export function judgeQuiz(id, view, guess) {
  const quiz = quizFor(id, view);
  if (!quiz) return null;
  if (id === 'eras') {
    const n = Math.round(Number(guess));
    if (!Number.isFinite(n) || n < quiz.min || n > quiz.max) return null;
    const actual = view.totals.models_used;
    const off = Math.abs(n - actual);
    return { hit: off <= 2, badge: off === 0 ? 'Exactly right' : off <= 2 ? 'Spot on' : `Off by ${off}`, text: `You guessed ${n}. Actual: ${b(count(actual, 'model'))}.` };
  }
  if (id === 'talk') {
    const said = TONES.find((t) => t.value === guess);
    if (!said) return null;
    const actual = TONES.find((t) => t.value === toneOf(view));
    const ratio = ratioOf(view);
    const hit = said === actual;
    return { hit, badge: hit ? 'Called it' : 'Not quite', text: `You said ${said.short}. It was ${b(ratio.text)} ${ratio.label}${hit ? '.' : `: ${actual.short}.`}` };
  }
  const names = COMPASSES.command.quadrants;
  if (!Object.hasOwn(names, guess)) return null;
  const actual = quadrantOf(view.compass.command);
  const hit = guess === actual;
  return { hit, badge: hit ? 'Nailed it' : 'Missed', text: hit ? `You picked ${b(names[guess])}, and that is where you landed.` : `You picked ${names[guess]}. You landed in ${b(names[actual])}.` };
}
