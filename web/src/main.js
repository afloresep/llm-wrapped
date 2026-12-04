// App controller. Decodes #d=, then shows either the landing page, the one-card story, the
// Share Studio grid or the opt-in Community Matrix. No network calls besides this page's own static
// files, until the person opens the Matrix (src/matrix.js is the only module that talks to it).
import { canonicalShare, decodeHash, encodeHash, unpackShare, cleanHandle } from './hash.js';
import { CARDS, COMPASSES, COMPASS_KEYS, CARD_CSS, renderCard, fitCard, cardSize, cardName, tok } from './cards.js';
import { cardToPng, saveBlob, zipStore, inlineFontCss, isMobilePhone, blobToDataUrl } from './export-png.js';
import { DEMO_SHARE } from './demo-data.js';
import { roastPromptFromFacts, sanitizeAgentRoast } from './core/roast.js';
import { importFile, parsePromptReply, memoryPrompt } from './web-import.js';
import { commentary, quizFor, judgeQuiz } from './story.js';
import { MATRIX_API } from './matrix-config.js';
import {
  MATRIX_YEAR, BOARDS, SERVER_POINT_CAP, compassKeys, getClientId, getSubmittedId, hasSubmitted, setSubmitted,
  canPersistClientId, getAnonPreference, setAnonPreference, inspectorJson,
  buildSubmission, matrixHandle, computePercentiles, describePoint, findRows, renderMatrixSvg,
  renderMatrixCardHtml, nearestPoint, isMatrixConfigured, fetchMatrix, submitMatrix, deleteMatrix,
  LEADERBOARD_PAGE, leaderboardRows, renderMiniCompassSvg, avatarUrl, xProfileUrl, gauge,
} from './matrix.js';

const $ = (id) => document.getElementById(id);
const COFFEE = 'https://buymeacoffee.com/afloresep';
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const state = {
  share: null, // the compact object behind #d=
  view: null, // unpackShare(share)
  demo: false,
  index: 0,
  compass: 'command',
  theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  mode: 'story', // 'story' | 'studio' | 'matrix'
  matrixFrom: null, // the deck view the Matrix was opened from (null: from the landing page)
  quiz: {}, // card id -> { guess } | { skipped: true }: answered or skipped, it stays open for this visit
  quizOff: false, // deep links, the studio and ?quiz=0 never wait for a guess
};

// ───────────────────────────── small helpers ─────────────────────────────
const cardOptions = () => ({ theme: state.theme, compass: state.compass });
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const int = (n) => Math.round(n ?? 0).toLocaleString('en-US');

function fileName(card) {
  const base = `llm-wrapped-${state.view.year}-${card.file}`;
  if (card.id === 'compass') return `${base}-${slug(state.view.compass[state.compass].archetype)}.png`;
  if (card.id === 'summary') return `${base}-${state.theme}.png`;
  return `${base}.png`;
}

let toastTimer = 0;
function toast(html, ms = 9000) {
  const el = $('toast');
  el.innerHTML = html;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}
const savedToast = (what) => toast(`Saved ${what} · 0 bytes uploaded. Made you laugh? <a href="${COFFEE}" target="_blank" rel="noopener">Buy @afloresep a coffee →</a>`);

async function copyText(text, done) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast(done, 4000);
}

function notice(message) {
  const el = $('notice');
  el.textContent = message ?? '';
  el.hidden = !message;
}

// ───────────────────────────── card frames (fixed artboards, scaled to fit) ─────────────────────────────
/** Put one rendered card into a frame element and scale it to `width` (CSS px). */
function mountCard(frame, id, width, maxHeight = Infinity) {
  frame.innerHTML = renderCard(id, state.view, cardOptions());
  const card = frame.firstElementChild;
  fitCard(card);
  sizeFrame(frame, id, width, maxHeight);
  return card;
}
function sizeFrame(frame, id, width, maxHeight = Infinity) {
  const { w, h } = cardSize(id);
  const s = Math.max(0.2, Math.min(width / w, maxHeight / h, 2));
  frame.style.width = `${Math.round(w * s)}px`;
  frame.style.height = `${Math.round(h * s)}px`;
  frame.style.setProperty('--s', String(s));
  frame.style.setProperty('--radius', `${Math.round(14 * s)}px`);
}

// ───────────────────────────── story ─────────────────────────────
/** Room for the card: the stage minus the commentary (beside the card on wide screens, under it on small ones). */
function stageRoom() {
  const stage = $('stage'), note = $('note');
  const cs = getComputedStyle(stage);
  let width = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  let height = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  if (cs.flexDirection === 'column') height -= note.offsetHeight + (parseFloat(cs.rowGap) || 0);
  else width -= note.offsetWidth + (parseFloat(cs.columnGap) || 0);
  return { width, height };
}

// ── guess first, then the card ──
const quizOpen = (id) => !state.quizOff && !state.quiz[id];
/** The question standing in front of this card right now, or null. */
const pendingQuiz = (id) => (quizOpen(id) ? quizFor(id, state.view) : null);
const QUIZ_NOTE = '<p>Take a guess before the card turns over.</p>';

function renderQuiz(quiz) {
  const panel = $('quiz');
  if (panel.dataset.quiz === quiz.id) return; // keep the slider where the person left it
  panel.dataset.quiz = quiz.id;
  const skip = '<button class="link" type="button" data-quiz-skip>Skip</button>';
  let body, go = skip;
  if (quiz.kind === 'range') {
    body = `<output class="quiz-num" id="quiz-out" for="quiz-range">${quiz.start}</output>
<p class="quiz-unit">${quiz.unit}</p>
<input class="quiz-range" id="quiz-range" type="range" min="${quiz.min}" max="${quiz.max}" step="1" value="${quiz.start}" aria-labelledby="quiz-q">
<div class="quiz-ends" aria-hidden="true"><span>${quiz.min}</span><span>${quiz.max}</span></div>`;
    go = `<button class="btn primary" type="submit">Lock in guess</button>${skip}`;
  } else if (quiz.kind === 'choice') {
    body = `<div class="quiz-choices">${quiz.options.map((o) => {
      const [, name, hint] = /^(.*?)(?:\s*\((.*)\))?$/.exec(o.label);
      return `<button class="btn" type="button" data-guess="${o.value}">${name}${hint ? `<span>${hint}</span>` : ''}</button>`;
    }).join('')}</div>`;
  } else {
    body = `<div class="quiz-compass">
${Object.entries(quiz.labels).map(([side, text]) => `<span class="ax ${side}" aria-hidden="true">${text}</span>`).join('')}
<div class="quads">${quiz.options.map((o) => `<button type="button" data-guess="${o.value}">${o.label}</button>`).join('')}</div>
</div>`;
  }
  panel.innerHTML = `<p class="quiz-q" id="quiz-q">${quiz.prompt}</p><div class="quiz-body">${body}</div><div class="quiz-go">${go}</div>`;
  panel.setAttribute('aria-labelledby', 'quiz-q');
  syncRange();
}
function syncRange() {
  const range = $('quiz-range');
  if (!range) return;
  $('quiz-out').textContent = range.value;
  range.style.setProperty('--p', `${((range.value - range.min) / (range.max - range.min)) * 100}%`);
}
/** A guess (or null for "skip") opens the card for the rest of the visit. */
function settleQuiz(guess) {
  const id = CARDS[state.index].id;
  if (!pendingQuiz(id)) return;
  const verdict = guess == null ? null : judgeQuiz(id, state.view, guess);
  if (guess != null && !verdict) return;
  state.quiz[id] = verdict ? { guess } : { skipped: true };
  if (id === 'compass') state.compass = 'command'; // the guess was about this compass
  $('quiz').dataset.quiz = '';
  render();
  syncHash();
  if (!reducedMotion.matches) {
    $('frame').animate(
      [
        { opacity: 0, transform: 'scale(.955)', filter: 'blur(9px)' },
        { opacity: 1, transform: 'none', filter: 'blur(0)' },
      ],
      { duration: 640, easing: 'cubic-bezier(.16,1,.3,1)' },
    );
    $('note').firstElementChild?.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 520, delay: 140, fill: 'backwards', easing: 'cubic-bezier(.16,1,.3,1)' });
  }
  $('next').focus({ preventScroll: true });
}

/** The commentary for the card on stage: the verdict on a guess, then two or three sentences. */
function noteHtml(id) {
  const answer = state.quiz[id];
  const verdict = answer?.guess != null && !state.quizOff ? judgeQuiz(id, state.view, answer.guess) : null;
  return `${verdict ? `<p class="result"><span class="badge${verdict.hit ? ' hit' : ''}">${verdict.badge}</span> ${verdict.text}</p>` : ''}<p>${commentary(id, state.view, { compass: state.compass })}</p>`;
}

/** Fit whatever is on stage (the card or the quiz in front of it) to the room left by the commentary. */
function fitStage() {
  const id = CARDS[state.index].id;
  const room = stageRoom();
  sizeFrame($('quiz').hidden ? $('frame') : $('quiz'), id, room.width, room.height);
}

let shownIndex = -1;
function renderStory(direction = 0) {
  const card = CARDS[state.index];
  const frame = $('frame'), panel = $('quiz');
  const quiz = pendingQuiz(card.id);
  // the dock and the commentary go in first: their height decides how much room the card gets
  $('context').hidden = !!quiz; // nothing about a card is offered before its guess
  $('compass-seg').hidden = !card.compass;
  $('roast-tools').hidden = card.id !== 'odds';
  $('plot-me').hidden = card.id !== 'compass' && card.id !== 'summary';
  if (card.id !== 'odds') closeRoastPanel();
  $('note').innerHTML = quiz ? QUIZ_NOTE : noteHtml(card.id);
  frame.hidden = !!quiz;
  panel.hidden = !quiz;
  const room = stageRoom();
  if (quiz) {
    frame.innerHTML = '';
    renderQuiz(quiz);
    sizeFrame(panel, card.id, room.width, room.height);
  } else {
    panel.dataset.quiz = '';
    mountCard(frame, card.id, room.width, room.height);
  }
  if (direction && shownIndex !== state.index && !reducedMotion.matches) {
    $('slot').animate(
      [
        { opacity: 0, transform: `translateX(${direction * 46}px) scale(.985)`, filter: 'blur(5px)' },
        { opacity: 1, transform: 'none', filter: 'blur(0)' },
      ],
      { duration: 520, easing: 'cubic-bezier(.16,1,.3,1)' },
    );
  }
  shownIndex = state.index;
  $('card-name').textContent = cardName(card.id, state.view);
  $('prev').disabled = state.index === 0;
  $('next').disabled = state.index === CARDS.length - 1;
  for (const b of $('progress').children) {
    const on = Number(b.dataset.index) === state.index;
    b.classList.toggle('on', on);
    b.classList.toggle('done', Number(b.dataset.index) < state.index);
    if (on) b.setAttribute('aria-current', 'step');
    else b.removeAttribute('aria-current');
  }
}

function go(index) {
  const next = Math.max(0, Math.min(CARDS.length - 1, index));
  if (next === state.index) return;
  const direction = next > state.index ? 1 : -1;
  state.index = next;
  renderStory(direction);
  syncHash();
}

// ───────────────────────────── studio ─────────────────────────────
function renderStudio() {
  const grid = $('grid');
  grid.innerHTML = '';
  for (const card of CARDS) {
    const li = document.createElement('li');
    li.className = `tile tile-${card.size}`;
    li.dataset.card = card.id;
    li.innerHTML = `<div class="frame"></div><div class="tile-foot"><span>${cardName(card.id, state.view)}</span><button class="btn quiet" type="button" data-download="${card.id}">Download PNG</button></div>`;
    grid.appendChild(li);
    mountCard(li.firstElementChild, card.id, li.clientWidth);
  }
}
function resizeStudio() {
  for (const li of $('grid').children) sizeFrame(li.firstElementChild, li.dataset.card, li.clientWidth);
}

// ───────────────────────────── shared chrome ─────────────────────────────
function segButtons(container) {
  container.replaceChildren(...COMPASS_KEYS.map((key) => {
    const title = COMPASSES[key].title;
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.compass = key;
    button.setAttribute('aria-pressed', String(key === state.compass));
    button.title = `${title}: ${state.view.compass[key].archetype}`;
    for (const [size, text] of [['long', title], ['short', title.split(' ')[0]]]) {
      const span = document.createElement('span');
      span.className = size;
      span.textContent = text;
      button.append(span);
    }
    return button;
  }));
}

function render() {
  const hasData = !!state.view;
  const matrix = state.mode === 'matrix';
  $('app').dataset.view = matrix ? 'matrix' : hasData ? state.mode : 'landing';
  $('landing').hidden = hasData || matrix;
  $('deck').hidden = !hasData || matrix;
  $('matrix').hidden = !matrix;
  syncPlotButtons();
  if (matrix) {
    renderMatrix();
    return;
  }
  if (!hasData) return;
  document.title = `LLM Wrapped ${state.view.year}${state.view.handle ? ` · ${state.view.handle}` : ''}`;
  $('year').textContent = state.view.year;
  $('story').hidden = state.mode !== 'story';
  $('studio').hidden = state.mode !== 'studio';
  $('mode').setAttribute('aria-pressed', String(state.mode === 'studio'));
  $('mode-label').textContent = state.mode === 'studio' ? 'Story' : 'Studio';
  $('mode-prefix').textContent = state.mode === 'studio' ? 'Back to ' : 'Share ';
  $('mode-extra').hidden = state.mode === 'studio';
  $('mode').setAttribute('aria-label', state.mode === 'studio' ? 'Back to the story' : `Share Studio, all ${CARDS.length} cards`);
  $('progress').hidden = state.mode !== 'story';
  // the slides are named for what this data shows (an estimate has no receipt and no eras)
  for (const seg of $('progress').children) {
    const name = cardName(CARDS[Number(seg.dataset.index)].id, state.view);
    seg.title = name;
    seg.setAttribute('aria-label', name);
  }
  segButtons($('compass-seg'));
  segButtons($('studio-seg'));
  if (document.activeElement !== $('handle')) $('handle').value = state.view.handle ?? '';
  if (state.mode === 'story') renderStory();
  else renderStudio();
}

function setTheme(theme) {
  state.theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = state.theme;
  document.querySelector('meta[name="theme-color"]').content = state.theme === 'dark' ? '#0E0F11' : '#E9E5DA';
  try { localStorage.setItem('llm-wrapped-theme', state.theme); } catch { /* private mode */ }
  for (const b of document.querySelectorAll('[data-action="theme"]')) b.setAttribute('aria-pressed', String(state.theme === 'dark'));
  if (state.view || state.mode === 'matrix') render();
  else renderPeek();
}

// ───────────────────────────── link <-> state ─────────────────────────────
let hashWrite = 0;
let ownHash = null;
/** Rewrite the URL fragment from the current state (replaceState: no history entries, no reload). */
function syncHash() {
  if (!state.view) {
    if (state.mode !== 'matrix') return;
    ++hashWrite;
    ownHash = `#${mx.tab === 'leaderboard' ? 'leaderboard' : 'matrix'}${state.compass !== 'command' ? `&compass=${state.compass}` : ''}`;
    history.replaceState(null, '', ownHash);
    return;
  }
  const mine = ++hashWrite;
  const tail = `${state.index ? `&card=${state.index + 1}` : ''}${state.compass !== 'command' ? `&compass=${state.compass}` : ''}${state.mode === 'studio' ? '&view=studio' : state.mode !== 'matrix' ? '' : mx.tab === 'leaderboard' ? '&view=leaderboard' : '&view=matrix'}`;
  const write = (head) => {
    if (mine !== hashWrite) return;
    ownHash = `#${head}${tail}`;
    history.replaceState(null, '', ownHash);
  };
  if (state.demo) write('demo');
  else encodeHash(state.share).then((enc) => write(`d=${enc}`));
}

function loadShare(share, { demo = false, params = new URLSearchParams(), initial = false } = {}) {
  share = canonicalShare(share);
  const view = unpackShare(share); // throws on anything that is not a share object
  state.share = share;
  state.view = view;
  state.demo = demo;
  const card = Number(params.get('card'));
  state.index = Number.isInteger(card) && card >= 1 && card <= CARDS.length ? card - 1 : 0;
  state.compass = COMPASS_KEYS.includes(params.get('compass')) ? params.get('compass') : 'command';
  state.mode = ['studio', 'matrix'].includes(params.get('view')) ? params.get('view') : params.get('view') === 'leaderboard' ? 'matrix' : 'story';
  state.matrixFrom = state.mode === 'matrix' ? 'story' : null;
  if (state.mode === 'matrix') mx.tab = params.get('view') === 'leaderboard' ? 'leaderboard' : 'matrix';
  // a link to one card, the studio and ?quiz=0 (or &quiz=0) go straight to the cards
  state.quiz = {};
  state.quizOff = params.has('card') || state.mode !== 'story' || params.get('quiz') === '0' || new URLSearchParams(location.search).get('quiz') === '0';
  $('quiz').dataset.quiz = '';
  shownIndex = -1;
  notice(null);
  render();
  // opening &view=matrix or &view=leaderboard loads the community data immediately; ordinary cards stay 0-network
  if (state.mode === 'matrix') loadMatrix();
}

/** `initial` is true only for the first route() at page load (hashchange passes an Event). */
async function route({ initial = false } = {}) {
  if (location.hash === ownHash) return; // our own replaceState
  const raw = location.hash.replace(/^#/, '');
  const params = new URLSearchParams(raw.startsWith('demo') ? raw.replace(/^demo&?/, '') : raw);
  if (params.get('theme') === 'dark' || params.get('theme') === 'light') setTheme(params.get('theme'));
  const board = raw === 'leaderboard' || raw.startsWith('leaderboard&');
  if (board || raw === 'matrix' || raw.startsWith('matrix&')) {
    // the Leaderboard or the Matrix on its own, straight from the landing page: no cards needed
    const mp = new URLSearchParams(raw.replace(/^(?:matrix|leaderboard)&?/, ''));
    state.share = state.view = null;
    state.demo = false;
    state.matrixFrom = null;
    state.mode = 'matrix';
    mx.tab = board ? 'leaderboard' : 'matrix';
    if (COMPASS_KEYS.includes(mp.get('compass'))) state.compass = mp.get('compass');
    notice(null);
    render();
    loadMatrix(); // explicit #leaderboard or #matrix route loads immediately; landing & cards stay 0-network
    return;
  }
  if (raw === 'demo' || raw.startsWith('demo&') || new URLSearchParams(location.search).has('demo')) {
    loadShare(structuredClone(DEMO_SHARE), { demo: true, params, initial });
    return;
  }
  const data = params.get('d');
  if (state.mode === 'matrix' && !data) state.mode = 'story'; // leaving a landing-page Matrix
  if (!data) {
    state.share = state.view = null;
    render();
    renderPeek();
    return;
  }
  try {
    loadShare(await decodeHash(data), { params, initial });
  } catch {
    state.share = state.view = null;
    render();
    renderPeek();
    notice('This link could not be read. The part after #d= is probably cut off: copy the whole link and try again.');
  }
}

// ───────────────────────────── landing ─────────────────────────────
function renderPeek() {
  const peek = $('peek');
  if (!peek || state.view) return;
  const keep = state.view;
  state.view = unpackShare(DEMO_SHARE);
  peek.innerHTML = '';
  for (const id of ['compass', 'receipt', 'talk', 'peak', 'odds']) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'peek-card';
    b.dataset.card = String(CARDS.findIndex((c) => c.id === id) + 1);
    b.setAttribute('aria-label', `Open the demo at: ${CARDS.find((c) => c.id === id).name}`);
    b.innerHTML = '<div class="frame"></div>';
    peek.appendChild(b);
    mountCard(b.firstElementChild, id, 278);
    b.firstElementChild.firstElementChild.setAttribute('aria-hidden', 'true');
  }
  state.view = keep;
}

async function openFile(file) {
  if (!file) return;
  notice(null);
  toast(`Reading ${file.name.replace(/[<>&]/g, '')} in this tab…`, 60_000);
  try {
    const { share, kind } = await importFile(file);
    loadShare(share);
    syncHash();
    toast(kind === 'payload' || kind === 'share' ? 'Loaded. 0 bytes uploaded.' : 'Export parsed in this tab. 0 bytes uploaded.', 5000);
  } catch (e) {
    $('toast').hidden = true;
    if (state.view) toast(e.message.replace(/[<>&]/g, ''), 9000);
    else notice(e.message);
  }
}

/** The phone path: a pasted reply to the copied prompt becomes cards. Returns false when it is not one yet. */
function buildFromReply(text, { quiet = false } = {}) {
  const error = $('reply-error');
  let share;
  try {
    ({ share } = parsePromptReply(text));
  } catch (e) {
    if (!quiet) {
      error.textContent = e.message;
      error.hidden = false;
    }
    return false;
  }
  error.hidden = true;
  $('reply-input').value = '';
  $('build-cards').classList.remove('primary');
  loadShare(share);
  syncHash();
  window.scrollTo(0, 0);
  toast('Built from the reply, in this tab. 0 bytes uploaded.', 3200);
  return true;
}

// ───────────────────────────── roast ─────────────────────────────
/** Aggregate facts for the roast prompt, built from the share link only. */
function roastFacts(v) {
  const T = v.totals, m = v.compass.metrics, pk = v.peak_chaos, rf = v.reflexes, t = v.talk;
  const c = v.compass;
  const facts = [`Year: ${v.year} (${T.active_days} active days out of ${T.days_in_period})`];
  const est = v.is_memory_estimate;
  if (est) facts.push(`${v.web.source}, estimated from its memory of the chats: about ${int(v.web.messages)} messages${v.web.topics.length ? `; top topics: ${v.web.topics.join(', ')}` : ''}`);
  else if (v.web) facts.push(`${v.web.source} export: ${int(v.web.messages)} messages in ${int(v.web.conversations)} conversations, ${int(v.web.words_typed)} words typed, ${int(v.web.words_received)} words received`);
  else {
    facts.push(
      `Total tokens: ${tok(T.total_tokens)} (${T.cache_hit_rate_pct}% of input served from cache)`,
      `List-price value of those tokens: $${int(T.est_api_cost_usd)}`,
      `Providers: ${v.providers.map((x) => `${x.label} ${x.share_pct}%`).join(', ')}`,
      `Models tried: ${T.models_used}. Top: ${v.models.slice(0, 3).map((x) => `${x.display_name} ${x.share_pct}%`).join(', ')}`,
      `Model eras: ${v.eras.chapters.map((x) => x.name).join(' | ')}`,
      `Sub-agents spawned: ${int(T.subagents_spawned)}; tool calls run by agents: ${int(T.tool_calls)}`,
    );
  }
  facts.push(`Human prompts: ${int(T.human_prompts)}${m.median_prompt_chars ? `, median length ${m.median_prompt_chars} chars` : ''}`);
  if (t) facts.push(`Impatient prompts (why / fix / still): ${int(t.impatient_prompts)}; polite prompts (please / thanks): ${int(t.polite_prompts)}; said "please" in ${int(t.please_prompts)} prompts`);
  facts.push(
    `Swore in ${m.swear_rate_pct}% of prompts; mid-flight corrections in ${m.steering_rate_pct}%`,
    `Command compass: x=${c.command.x} (-10 vibe coder .. +10 micromanager), y=${c.command.y} (-10 polite .. +10 boss) -> ${c.command.archetype}`,
    `Vibe compass: x=${c.vibe.x} (-10 nerd .. +10 shipper), y=${c.vibe.y} (-10 touches grass .. +10 unhinged) -> ${c.vibe.archetype}`,
    `Stack compass: x=${c.stack.x} (-10 research / infra .. +10 SaaS / product), y=${c.stack.y} (-10 loyalist .. +10 day-1 chaser) -> ${c.stack.archetype}`,
    `AI values: ${v.values.map((x) => `${x.label} (${x.stat})`).join('; ')}`,
  );
  if (!est) facts.push(`Longest streak: ${pk.longest_streak.days} days`);
  if (rf && est) {
    if (rf.top_command) facts.push(`Most repeated whole-prompt command: "${rf.top_command.phrase}" (about ${int(rf.top_command.count)} times)`);
    facts.push(`Apologies to the model: ${int(rf.apologies_count)}`);
  } else if (rf) {
    if (rf.top_command) facts.push(`Most repeated whole-prompt command: "${rf.top_command.phrase}" (${int(rf.top_command.count)} times); ${rf.short_prompts_pct}% of prompts are three words or fewer`);
    facts.push(
      `Longest prompt: ${int(rf.max_chars)} chars (95% are under ${int(rf.p95_chars)})`,
      `Meltdown signals: ${int(rf.all_caps_yells)} ALL-CAPS prompts, ${int(rf.panic_punctuation)} with ??? or !!!, ${int(rf.retry_loop_count)} retries (still / wrong / again), ${int(rf.rollback_count)} rollbacks (undo / revert), ${int(rf.apologies_count)} apologies`,
    );
  }
  if (pk.busiest_token_day) facts.push(`Busiest day: ${pk.busiest_token_day.date}, ${tok(pk.busiest_token_day.tokens)} tokens (${pk.busiest_token_day.pct_of_year}% of the year), mostly ${pk.busiest_token_day.top_model}`);
  if (pk.longest_session) facts.push(`Longest single session: ${int(pk.longest_session.messages)} model responses over ${pk.longest_session.duration_hours} hours`);
  const hours = pk.hourly_prompts_local ?? [];
  if (Math.max(...hours, 0) > 0) facts.push(`Peak prompting hour: ${String(hours.indexOf(Math.max(...hours))).padStart(2, '0')}:00 local; ${pk.night_owl_pct_22_06}% of prompts between 22:00 and 06:00`);
  facts.push(`AI uprising survival odds: ${v.survival_odds.odds_pct}%`);
  return facts;
}

function closeRoastPanel() {
  $('roast-panel').hidden = true;
  $('paste-roast').setAttribute('aria-expanded', 'false');
}

function applyRoast(text) {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('No JSON found. Paste the reply that looks like {"archetype": "…", "roast": ["…", "…", "…"]}.');
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error('That JSON does not parse. Paste the reply exactly as the agent wrote it.');
  }
  const agent = sanitizeAgentRoast(parsed);
  state.share.ag = [agent.archetype, agent.roast];
  state.view = unpackShare(state.share);
}

// ───────────────────────────── downloads ─────────────────────────────
async function withBusy(button, label, work) {
  if (button.disabled) return;
  const before = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    await work();
  } catch (e) {
    toast(`Export failed: ${String(e.message ?? e).replace(/[<>&]/g, '')}. Try again, or use another browser.`, 9000);
  } finally {
    button.disabled = false;
    button.textContent = before;
  }
}

/** Render a card off-screen at its natural size (for exports of cards that are not on stage). */
function offscreenCard(id, options = cardOptions()) {
  const host = document.createElement('div');
  host.className = 'offscreen';
  host.innerHTML = renderCard(id, state.view, options);
  document.body.appendChild(host);
  fitCard(host.firstElementChild);
  return { card: host.firstElementChild, done: () => host.remove() };
}

let pendingExport = null;
function closeSaveSheet() {
  const sheet = $('save-sheet');
  if (!sheet) return;
  sheet.hidden = true;
  $('save-sheet-img').removeAttribute('src');
  pendingExport = null;
}
async function openSaveSheet(blob, name) {
  const sheet = $('save-sheet');
  if (!sheet) { saveBlob(blob, name); return; }
  pendingExport = { blob, name };
  $('save-sheet-img').src = await blobToDataUrl(blob);
  const file = new File([blob], name, { type: 'image/png' });
  const canShare = typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare({ files: [file] }));
  $('save-sheet-share').hidden = !canShare;
  sheet.hidden = false;
}

async function downloadCard(id, button) {
  const card = CARDS.find((c) => c.id === id);
  await withBusy(button, 'Rendering…', async () => {
    const { card: el, done } = offscreenCard(id);
    let blob;
    try {
      blob = await cardToPng(el, { scale: 2 });
    } finally {
      done();
    }
    const name = fileName(card);
    if (isMobilePhone()) {
      await openSaveSheet(blob, name);
    } else {
      saveBlob(blob, name);
    }
    savedToast('2× PNG');
  });
}

async function downloadAll(button) {
  await withBusy(button, `Rendering ${CARDS.length + COMPASS_KEYS.length} PNGs…`, async () => {
    const files = [];
    const add = async (id, name, options) => {
      const { card, done } = offscreenCard(id, options);
      try {
        files.push({ name, bytes: new Uint8Array(await (await cardToPng(card, { scale: 2 })).arrayBuffer()) });
      } finally {
        done();
      }
    };
    const v = state.view;
    for (const c of CARDS) {
      if (c.id === 'compass') {
        for (const [i, k] of COMPASS_KEYS.entries()) await add(c.id, `${c.file.slice(0, 2)}${'abc'[i]}-compass-${slug(v.compass[k].archetype)}.png`, { theme: state.theme, compass: k });
      } else if (c.id === 'summary') {
        await add(c.id, `${c.file.slice(0, 2)}a-summary-light.png`, { theme: 'light', compass: state.compass });
        await add(c.id, `${c.file.slice(0, 2)}b-summary-dark.png`, { theme: 'dark', compass: state.compass });
      } else await add(c.id, `${c.file}.png`, cardOptions());
    }
    saveBlob(zipStore(files), `llm-wrapped-${v.year}-cards.zip`);
    savedToast(`${files.length} PNGs at 2×`);
  });
}

// ───────────────────────────── community matrix (opt-in) ─────────────────────────────
// Nothing below runs until the person opens the Matrix view or presses a "Plot me" button.
const MX_SIZE = 560; // the plot's SVG units; CSS scales it to the column
// data: the community response; cache: the same response, kept for this visit;
// armed: the person has asked for the Matrix at least once (before that, nothing is requested)
// tab: 'leaderboard' | 'matrix'; board, query and limit drive the Leaderboard table; find: the
// Matrix directory search; selected / pinned: the highlighted dot (pinned may be past the scatter cap)
const mx = { data: null, cache: null, armed: false, loading: false, error: null, tab: 'leaderboard', board: 'tokens', query: '', limit: LEADERBOARD_PAGE, find: '', selected: null, pinned: null };
let mxRequest = 0;
let matrixBusy = false; // one submit or delete at a time, shared by both buttons

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

function syncPlotButtons() {
  const done = hasSubmitted();
  const label = done ? 'View my dot on Matrix' : 'Plot me on the Matrix';
  $('studio-plot').textContent = label;
  // the dock is narrow on a phone: a short label there, the full one as the accessible name
  $('plot-me').replaceChildren(el('span', 'long', label), el('span', 'short', done ? 'My dot' : 'Plot me'));
  $('plot-me').setAttribute('aria-label', label);
  $('matrix-plot').textContent = done ? 'Update / Remove my dot' : '+ Plot my stats';
}

/**
 * Open the community view on the Leaderboard or the Matrix tab (and with `dialog`, the submission
 * dialog). This is the first network request.
 */
function openMatrix({ dialog = false, tab = 'leaderboard' } = {}) {
  if (state.mode !== 'matrix') state.matrixFrom = state.view ? state.mode : null;
  state.mode = 'matrix';
  mx.tab = tab === 'matrix' ? 'matrix' : 'leaderboard';
  closeRoastPanel();
  render();
  syncHash();
  window.scrollTo(0, 0);
  loadMatrix();
  if (dialog) openMatrixDialog();
}
function closeMatrix() {
  closeMatrixDialog();
  if (!state.view) return goHome();
  state.mode = state.matrixFrom === 'studio' ? 'studio' : 'story';
  shownIndex = -1;
  render();
  syncHash();
  window.scrollTo(0, 0);
}
function goHome() {
  history.pushState(null, '', location.pathname + location.search.replace(/[?&]demo\b/, ''));
  ownHash = null;
  route();
}

async function loadMatrix({ force = false } = {}) {
  if (!isMatrixConfigured(MATRIX_API)) {
    mx.error = { code: 'unconfigured', message: 'The Community Matrix opens soon. Nothing was requested and nothing was sent.' };
    renderMatrix();
    return;
  }
  mx.armed = true;
  if (force) mx.cache = null;
  if (mx.cache) {
    mx.data = mx.cache;
    mx.error = null;
    return renderMatrix();
  }
  const ticket = ++mxRequest;
  mx.loading = true;
  mx.error = null;
  renderMatrix();
  try {
    // one request for everyone: the API counts and ranks every dot itself
    const data = await fetchMatrix({ year: MATRIX_YEAR, source: 'all' });
    mx.cache = data;
    if (ticket === mxRequest) mx.data = data;
  } catch (e) {
    if (ticket === mxRequest) mx.error = { code: e.code ?? 'network', message: e.message };
  } finally {
    if (ticket === mxRequest) {
      mx.loading = false;
      if (state.mode === 'matrix') renderMatrix();
    }
  }
}

/** Your dot: the plotted one when this browser submitted, else a local preview from the loaded deck. */
function myDot() {
  const id = getSubmittedId();
  const own = id ? mx.data?.points.find((p) => p.id === id) : null;
  if (own) return { mine: own, label: own.handle ?? 'You' };
  if (!state.view || state.demo) return { mine: null, label: null };
  try {
    return { mine: buildSubmission(state.view, { clientId: '' }), label: 'You (preview)' };
  } catch {
    return { mine: null, label: null };
  }
}

function matrixSeg(container, items, current, attr) {
  container.replaceChildren(...items.map(({ key, label }) => {
    const b = el('button', null, label);
    b.type = 'button';
    b.dataset[attr] = key;
    b.setAttribute('aria-pressed', String(key === current));
    return b;
  }));
}

let mxMine = { mine: null, label: null }; // your dot, as of the last renderMatrix()
let mxShown = null; // the dot in the inspector right now (hover preview or the selection)
let findPoints = new Map(); // directory row id -> point, for picking a row

/** The highlighted dot: a plotted one, or a pinned one from the Leaderboard or the directory. */
function selectedPoint() {
  if (!mx.selected) return null;
  return mx.data?.points.find((p) => p.id === mx.selected) ?? (mx.pinned?.id === mx.selected ? mx.pinned : null);
}

function renderMatrix() {
  const points = mx.data?.points ?? [];
  mxMine = myDot();
  const { mine, label } = mxMine;
  const compass = state.compass;
  const configured = isMatrixConfigured(MATRIX_API);
  const idle = !mx.data && !mx.loading && !mx.error; // nothing requested yet
  const lb = mx.tab === 'leaderboard';
  const title = `${MATRIX_YEAR} ${lb ? 'Leaderboard' : 'Community Matrix'}`;
  document.title = `LLM Wrapped · ${title}`;
  $('matrix-title').textContent = title;
  $('matrix').dataset.tab = mx.tab;
  $('lb-pane').hidden = !lb;
  $('mx-pane').hidden = lb;
  for (const key of ['leaderboard', 'matrix']) {
    if (key === mx.tab) $(`mx-tab-${key}`).setAttribute('aria-current', 'page');
    else $(`mx-tab-${key}`).removeAttribute('aria-current');
  }
  $('matrix-back').title = !state.view ? 'Back to the start' : state.matrixFrom === 'studio' ? 'Back to the Studio' : 'Back to the cards';
  $('matrix-load-row').hidden = true;
  // header count
  const total = mx.data ? mx.data.total : 0;
  $('matrix-count').textContent = mx.loading && !mx.data
    ? `Loading the ${lb ? 'Leaderboard' : 'Matrix'}…`
    : mx.data
      ? `${int(total)} ${total === 1 ? 'dev' : 'devs'} ${lb ? 'ranked' : 'plotted'}`
      : mx.error?.code === 'unconfigured' || !configured ? 'Opening soon'
        : idle ? `Loading the ${lb ? 'Leaderboard' : 'Matrix'}…` : 'Not reachable right now';
  const status = $('matrix-status');
  status.textContent = mx.error?.message ?? '';
  status.classList.toggle('bad', !!mx.error && mx.error.code !== 'unconfigured');
  status.hidden = !mx.error;
  $('matrix-png').disabled = !mx.data;
  // controls
  matrixSeg($('matrix-compass'), COMPASS_KEYS.map((key) => ({ key, label: COMPASSES[key].title.split(' ')[0] })), compass, 'mxCompass');
  // the Leaderboard table: render only when its tab is active
  if (lb) return renderLeaderboard();
  // the plot, with your dot and the selected one in terracotta
  const sel = selectedPoint();
  const box = $('matrix-plot-box');
  box.setAttribute('aria-busy', String(mx.loading));
  box.innerHTML = renderMatrixSvg({ points, mine, selected: sel, compassKey: compass, theme: state.theme, width: MX_SIZE, height: MX_SIZE, medians: mx.data?.medians ?? null, mineLabel: label });
  showPoint(sel);
  renderFindList();
}

/** Who a dot is, as the inspector and the percentiles name it. */
const isMine = (p) => !!p && (p === mxMine.mine || (!!p.id && p.id === getSubmittedId()));

/**
 * Fill the inspector and "Where ... lands" for one dot (the selection, or a hover preview); with
 * none, the hint, and your own percentiles when you have a dot. Every value goes in as text.
 */
function showPoint(p) {
  mxShown = p ?? null;
  for (const hot of $('matrix-plot-box').querySelectorAll('circle.hot')) hot.classList.remove('hot');
  $('matrix-readout').hidden = !p;
  $('matrix-inspect-hint').hidden = !!p;
  if (p) {
    const d = describePoint(p, state.compass);
    const who = $('mx-r-who');
    const href = xProfileUrl(d.handle);
    if (href) {
      const a = el('a', 'mx-handle', d.handle);
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      who.textContent = '';
      who.replaceChildren(a);
    } else {
      who.replaceChildren();
      who.textContent = d.who;
    }
    $('mx-r-av').replaceChildren(lbAvatar(d));
    $('mx-r-arch').textContent = d.archetype;
    $('mx-r-tokens').textContent = d.tokens;
    $('mx-r-spend').textContent = d.spend;
    $('mx-r-swear').textContent = d.swears;
    $('mx-r-subs').textContent = d.subagents;
    if (p.id) $('matrix-plot-box').querySelector(`circle[data-point-id="${CSS.escape(p.id)}"]`)?.classList.add('hot');
  }
  renderWhere(p ?? mxMine.mine);
}

/** Live percentiles for `subject` against everyone else on the map. */
function renderWhere(subject) {
  const where = $('matrix-where');
  where.hidden = !subject;
  if (!subject) return;
  const points = mx.data?.points ?? [];
  const mine = isMine(subject);
  const name = mine ? null : subject.handle ?? 'this dev';
  $('matrix-where-title').textContent = mine ? 'Where you land' : `Where ${name} lands`;
  const pc = computePercentiles(subject, points, state.compass);
  const whose = mine ? (getSubmittedId() ? 'Your dot' : 'Your loaded cards') : name.replace(/^this/, 'This');
  $('matrix-where-list').replaceChildren(...(pc.enough
    ? [...pc.items.map((it) => {
        const li = el('li');
        li.append(el('span', null, it.label), el('b', null, `${it.pct}%`));
        li.setAttribute('aria-label', it.text);
        return li;
      }), el('li', 'fine', `${whose}, against ${int(pc.n)} other plotted ${pc.n === 1 ? 'dev' : 'devs'}.`),
      ...(mx.data?.sampled ? [el('li', 'fine', `Based on the latest ${int(SERVER_POINT_CAP)} plotted devs`)] : [])]
    : [el('li', 'fine', mx.data ? 'Percentiles appear once three or more devs are plotted here.' : 'Percentiles appear when the Matrix loads.')]));
}

/** The directory beside the plot: everyone ranked by tokens, or the handles matching #mx-find. */
function renderFindList() {
  const res = findRows({ points: mx.data?.points ?? [], boardPoints: mx.data?.boardPoints ?? null, query: mx.find, compassKey: state.compass });
  findPoints = new Map(res.rows.map((r) => [r.id, r.point]));
  const mineId = getSubmittedId();
  $('mx-list').replaceChildren(...res.rows.map((r) => {
    const li = el('li');
    const b = el('button', `mx-item${r.id === mx.selected ? ' on' : ''}`);
    b.type = 'button';
    b.dataset.mxPick = r.id;
    if (r.id === mx.selected) b.setAttribute('aria-current', 'true');
    b.setAttribute('aria-label', `Show ${r.who} on the Matrix, rank ${r.rank}`);
    const name = el('span', 'mx-item-name');
    const line = el('span', 'mx-item-line');
    line.append(el('span', 'mx-item-who', r.who));
    if (r.id === mineId) line.append(el('span', 'lb-you', 'You'));
    name.append(line, el('span', 'mx-item-arch', r.archetype));
    const stat = el('span', 'mx-item-stat');
    stat.append(el('b', null, r.primary));
    if (r.secondary) stat.append(el('small', null, r.secondary));
    b.append(el('span', 'mx-item-rank', String(r.rank)), lbAvatar(r), name, stat);
    li.append(b);
    return li;
  }));
  const q = mx.find.trim();
  const shown = res.rows.length;
  $('mx-list-note').textContent = !mx.data ? (mx.loading ? 'Loading the community…' : 'The community appears when the Matrix loads.')
    : q ? (res.total ? `${int(res.total)} ${res.total === 1 ? 'handle matches' : 'handles match'} ${q}` : `No handle on the map matches ${q}.`)
      : res.ranked ? `Community builders, ranked by tokens${shown < res.total ? ` · top ${int(shown)} of ${int(res.total)}` : ''}` : 'Nobody is on the map yet.';
  return res;
}

/** Highlight one dot on the plot, open its card and its percentiles (null clears the selection). */
function selectPoint(p, { scroll = false } = {}) {
  mx.selected = p?.id ?? null;
  mx.pinned = p ?? null;
  renderMatrix();
  if (scroll) $('matrix-plot-box').scrollIntoView?.({ block: 'nearest', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
}

/** Typing a full handle selects it; Enter picks the exact match or the first row. */
function findInput() {
  mx.find = $('mx-find').value;
  const res = renderFindList();
  if (res.exact && res.exact.id !== mx.selected) selectPoint(res.exact);
}
function findEnter(e) {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const res = findRows({ points: mx.data?.points ?? [], boardPoints: mx.data?.boardPoints ?? null, query: $('mx-find').value, compassKey: state.compass, limit: 1 });
  const p = res.exact ?? res.rows[0]?.point;
  if (p) selectPoint(p, { scroll: true });
}

function pickPoint(e) {
  const box = $('matrix-plot-box');
  const rect = box.getBoundingClientRect();
  if (!rect.width) return;
  const k = MX_SIZE / rect.width;
  const radius = (e.pointerType === 'mouse' ? 12 : 22) * k;
  const sel = selectedPoint();
  const candidates = sel && !(mx.data?.points ?? []).includes(sel) ? [...(mx.data?.points ?? []), sel] : mx.data?.points ?? [];
  const p = nearestPoint(candidates, state.compass, (e.clientX - rect.left) * k, (e.clientY - rect.top) * k, { width: MX_SIZE, height: MX_SIZE, radius });
  if (e.type === 'click') return selectPoint(p);
  // hovering previews a dot in the card without moving the highlight
  if (p && p !== mxShown) showPoint(p);
}

async function downloadMatrix(button) {
  if (!mx.data) return;
  await withBusy(button, 'Rendering…', async () => {
    const points = mx.data.points;
    const own = myDot();
    // your dot, or else the dot you found on the map
    const sel = own.mine ? null : selectedPoint();
    const mine = own.mine ?? sel;
    const label = own.mine ? own.label : sel ? sel.handle ?? 'Anonymous' : null;
    const host = document.createElement('div');
    host.className = 'offscreen';
    host.innerHTML = renderMatrixCardHtml({
      points, mine, compassKey: state.compass, theme: state.theme,
      total: mx.data.total,
      percentiles: mine ? computePercentiles(mine, points, state.compass) : null,
      medians: mx.data.medians, mineLabel: label,
    });
    document.body.appendChild(host);
    let blob;
    try {
      blob = await cardToPng(host.firstElementChild, { scale: 2 });
    } finally {
      host.remove();
    }
    const name = `llm-wrapped-${MATRIX_YEAR}-community-matrix-${compassKeys(state.compass).app}.png`;
    if (isMobilePhone()) await openSaveSheet(blob, name);
    else saveBlob(blob, name);
    savedToast('1080 × 1080 PNG');
  });
}

// ── the Leaderboard table ──
// Rows are built with createElement and textContent only. The one innerHTML is the mini compass,
// whose markup carries nothing but clamped numbers. Handles are linked, and avatars requested from
// our own Worker, only after matrixHandle() accepts them.
let lbPoints = new Map(); // row id -> point, for opening a row on the Matrix
const avatarMiss = new Set(); // avatar URLs that failed this visit: re-renders show the monogram without asking again

function lbGauge(cls, g, title) {
  const track = el('span', `lb-gauge ${cls}`);
  track.title = title;
  track.setAttribute('role', 'img');
  track.setAttribute('aria-label', title);
  const fill = el('i', 'lb-fill');
  fill.style.left = `${g.from}%`;
  fill.style.width = `${g.width}%`;
  const dot = el('b', 'lb-dot');
  dot.style.left = `${g.at}%`;
  track.append(fill, dot);
  return track;
}

function lbAvatar(r) {
  const av = el('span', `lb-av q${r.quadrant}${r.handle || r.who !== 'Anonymous' ? '' : ' anon'}`);
  av.append(el('span', 'lb-av-init', r.initials));
  const src = avatarUrl(r.handle, MATRIX_API);
  if (src && !avatarMiss.has(src)) {
    const img = el('img', 'lb-av-img');
    img.alt = '';
    img.width = 36;
    img.height = 36;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.setAttribute('referrerpolicy', 'no-referrer');
    img.addEventListener('error', () => { img.hidden = true; avatarMiss.add(src); }); // the monogram underneath shows instead
    img.src = src;
    av.append(img);
  }
  return av;
}

function lbRow(r, mineId) {
  const mine = r.id === mineId;
  const li = el('li', `lb-row${mine ? ' mine' : ''}`);
  li.dataset.lbId = r.id;
  const rank = el('span', `lb-rank${r.rank <= 3 ? ` m${r.rank}` : ''}`, String(r.rank));
  rank.setAttribute('aria-label', `Rank ${r.rank}`);
  // builder: avatar, handle, archetype and provider
  const who = el('div', 'lb-who');
  const name = el('div', 'lb-name');
  const line = el('div', 'lb-line');
  const href = xProfileUrl(r.handle);
  if (href) {
    const a = el('a', 'lb-handle', r.handle);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    line.append(a);
  } else line.append(el('span', 'lb-handle', r.who));
  if (mine) line.append(el('span', 'lb-you', 'You'));
  const sub = el('div', 'lb-sub');
  sub.append(el('span', 'lb-arch', `${r.archetype} · ${r.provider}`));
  name.append(line, sub);
  who.append(lbAvatar(r), name);
  // the active metric
  const stat = el('div', 'lb-stat');
  stat.append(el('b', null, r.primary), el('small', null, r.secondary));
  // compass: two gauges and the glyph that opens this dot on the Matrix
  const boss = lbGauge('boss', gauge(r.boss), r.bossTitle);
  const micro = lbGauge('micro', gauge(r.micro), r.microTitle);
  const open = el('button', 'lb-compass');
  open.type = 'button';
  open.dataset.lbId = r.id;
  open.title = `${r.archetype}: ${r.micro}, ${r.boss}`;
  open.setAttribute('aria-label', `Show ${r.who} on the Matrix`);
  open.innerHTML = renderMiniCompassSvg(r.point, state.theme);
  li.append(rank, who, stat, boss, micro, open);
  if (mine) li.setAttribute('aria-label', `You, rank ${r.rank}`);
  return li;
}

function renderLeaderboard() {
  const res = leaderboardRows({ points: mx.data?.points ?? [], boardPoints: mx.data?.boardPoints ?? null, board: mx.board, query: mx.query, limit: mx.limit });
  mx.board = res.board;
  $('board-tabs').replaceChildren(...BOARDS.map(({ key, tab }) => {
    const b = el('button', null, tab);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.dataset.board = key;
    b.setAttribute('aria-selected', String(key === mx.board));
    b.tabIndex = key === mx.board ? 0 : -1;
    return b;
  }));
  $('lb-col-metric').textContent = BOARDS.find((b) => b.key === mx.board).column;
  const mineId = getSubmittedId();
  lbPoints = new Map(res.rows.map((r) => [r.id, r.point]));
  $('board-rows').replaceChildren(...res.rows.map((r) => lbRow(r, mineId)));
  const q = mx.query.trim();
  $('board-empty').textContent = q && res.ranked ? `No handle on this board matches ${q}.` : 'Nobody on this board yet.';
  $('board-empty').hidden = res.rows.length > 0 || !mx.data;
  const more = res.total - res.rows.length;
  $('lb-more').hidden = more <= 0;
  $('lb-more').textContent = `Show ${int(Math.min(LEADERBOARD_PAGE, more))} more`;
  $('lb-note').textContent = !mx.data || !res.ranked ? ''
    : `${q ? `${int(res.total)} of ${int(res.ranked)}` : int(res.ranked)} on this board${mx.data.sampled ? ' · top rows ranked over everyone' : ''}`;
}

/** A row (or its compass) opens that dot on the Matrix tab: highlighted, labelled, its card and percentiles open. */
function openRow(id) {
  const p = lbPoints.get(id);
  if (!p) return;
  mx.tab = 'matrix';
  selectPoint(p);
  syncHash();
  $('matrix-plot-box').scrollIntoView?.({ block: 'center', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
}
function setTab(tab) {
  if (tab !== 'leaderboard' && tab !== 'matrix') return;
  mx.tab = tab;
  renderMatrix();
  syncHash();
}

// ── the opt-in dialog ──
let dialogReturn = null;
const dialogOpen = () => !$('matrix-dialog').hidden;
function mxError(message) {
  $('mxd-error').textContent = message ?? '';
  $('mxd-error').hidden = !message;
}
/**
 * The exact body that would be sent, shown before anything is sent. The inspector masks the
 * private browser key (a screenshot must never leak it); the byte count is the real body's.
 */
function previewSubmission() {
  const raw = $('mxd-handle').value.trim();
  const anonymous = $('mxd-anon').checked;
  $('mxd-handle').disabled = anonymous;
  $('mxd-handle').toggleAttribute('aria-invalid', !anonymous && matrixHandle(raw) === undefined);
  $('mxd-anon-note').hidden = !(anonymous && hasSubmitted());
  const payload = buildSubmission(state.view, { handle: matrixHandle(raw) ?? null, anonymous, clientId: getClientId() });
  const json = JSON.stringify(payload);
  $('mxd-size').textContent = `Inspect the exact ${new TextEncoder().encode(json).length} bytes sent`;
  $('mxd-json').textContent = inspectorJson(payload);
  return payload;
}
function openMatrixDialog() {
  dialogReturn = document.activeElement;
  const real = !!state.view && !state.demo;
  $('mxd-demo').hidden = real;
  $('mxd-real').hidden = !real;
  $('mxd-why').textContent = state.demo ? 'This is the demo deck, with invented numbers, so it cannot go on the Matrix.' : 'There are no cards loaded in this tab yet.';
  const done = hasSubmitted();
  // removing your dot never needs a deck: it is offered whenever this browser plotted one
  $('mxd-remove-row').hidden = !done;
  $('mxd-title').textContent = !real ? (done ? 'Your dot on the Matrix' : 'Plot your own dot') : done ? 'Update or remove my dot' : 'Plot me on the Matrix';
  mxError(null);
  if (real) {
    $('mxd-handle').value = state.view.handle ?? '';
    $('mxd-anon').checked = getAnonPreference(); // updating an anonymous dot never reveals the deck's handle
    $('mxd-ephemeral').hidden = canPersistClientId();
    $('mxd-submit').textContent = done ? 'Update my dot' : 'Plot me on the Matrix';
    $('matrix-form').querySelector('details').open = false;
    previewSubmission();
  }
  $('matrix-dialog').hidden = false;
  (real ? $('mxd-handle') : $('mxd-start')).focus();
}
function closeMatrixDialog() {
  if (!dialogOpen()) return;
  $('matrix-dialog').hidden = true;
  if (dialogReturn?.isConnected) dialogReturn.focus({ preventScroll: true });
  dialogReturn = null;
}

/** Run one Matrix write. Submit and delete share the lock, so their requests can never overlap. */
async function withMatrixLock(button, label, work) {
  if (matrixBusy) return;
  matrixBusy = true;
  const buttons = [$('mxd-submit'), $('mxd-remove')];
  const before = button.textContent;
  for (const b of buttons) b.disabled = true;
  button.textContent = label;
  try {
    await work();
  } catch (e) {
    mxError(String(e?.message ?? e));
  } finally {
    matrixBusy = false;
    for (const b of buttons) b.disabled = false;
    button.textContent = before;
  }
}

async function submitDot() {
  if (!state.view || state.demo || matrixBusy) return;
  const raw = $('mxd-handle').value.trim();
  const anonymous = $('mxd-anon').checked;
  if (!anonymous && matrixHandle(raw) === undefined) return mxError('On the Matrix a handle is up to 30 letters, digits or underscores. Edit it, or tick "Stay anonymous".');
  if (!isMatrixConfigured(MATRIX_API)) return mxError('The Community Matrix opens soon. Nothing was sent.');
  const payload = previewSubmission();
  await withMatrixLock($('mxd-submit'), 'Plotting…', async () => {
    const res = await submitMatrix({ payload });
    setSubmitted(res.id);
    setAnonPreference(anonymous);
    closeMatrixDialog();
    syncPlotButtons();
    toast(res.updated ? 'Your dot moved. Only the summary numbers you inspected were sent.' : 'You are on the Matrix. Only the summary numbers you inspected were sent.', 6000);
    if (state.mode === 'matrix') await loadMatrix({ force: true });
    else openMatrix();
  });
}
async function removeDot() {
  if (matrixBusy) return;
  if (!isMatrixConfigured(MATRIX_API)) return mxError('The Community Matrix opens soon. Nothing was sent.');
  await withMatrixLock($('mxd-remove'), 'Removing…', async () => {
    const res = await deleteMatrix({ clientId: getClientId() });
    if (!res?.ok) return mxError('The Matrix did not confirm the removal. Try again in a minute.');
    setSubmitted(null); // only once the server answered: a failed request keeps the way to retry
    closeMatrixDialog();
    syncPlotButtons();
    toast(res.deleted === true ? 'Removed your dot from the Community Matrix.' : 'No saved dot was found on the Matrix.', 5000);
    if (state.mode === 'matrix') await loadMatrix({ force: true });
  });
}

function wireMatrix() {
  $('open-matrix').addEventListener('click', () => openMatrix());
  $('matrix-open').addEventListener('click', () => openMatrix());
  $('nav-leaderboard').addEventListener('click', () => openMatrix({ tab: 'leaderboard' }));
  $('nav-matrix').addEventListener('click', () => openMatrix({ tab: 'matrix' }));
  $('nav-wrapped').addEventListener('click', (e) => { e.preventDefault(); window.scrollTo(0, 0); });
  for (const id of ['plot-me', 'studio-plot']) $(id).addEventListener('click', () => openMatrix({ dialog: !hasSubmitted(), tab: 'matrix' }));
  $('matrix-plot').addEventListener('click', openMatrixDialog);
  $('matrix-back').addEventListener('click', closeMatrix);
  $('matrix-home').addEventListener('click', (e) => { e.preventDefault(); closeMatrixDialog(); goHome(); });
  $('matrix-png').addEventListener('click', (e) => downloadMatrix(e.currentTarget));
  $('matrix-load').addEventListener('click', () => loadMatrix()); // the explicit ask after landing on #matrix
  $('matrix').addEventListener('click', (e) => {
    const cmp = e.target.closest('button[data-mx-compass]');
    if (cmp) { state.compass = cmp.dataset.mxCompass; renderMatrix(); syncHash(); }
    const tab = e.target.closest('button[data-board]');
    if (tab) { mx.board = tab.dataset.board; mx.limit = LEADERBOARD_PAGE; renderLeaderboard(); $('board-tabs').querySelector(`[data-board="${mx.board}"]`)?.focus(); }
    const view = e.target.closest('button[data-mx-tab]');
    if (view) setTab(view.dataset.mxTab);
    const row = e.target.closest('[data-lb-id]');
    if (row && !e.target.closest('a')) openRow(row.dataset.lbId);
    const pick = e.target.closest('button[data-mx-pick]');
    if (pick && findPoints.has(pick.dataset.mxPick)) selectPoint(findPoints.get(pick.dataset.mxPick), { scroll: true });
  });
  // find a handle on the map: all in this tab, no request
  $('mx-find').addEventListener('input', findInput);
  $('mx-find').addEventListener('keydown', findEnter);
  // search and paging stay in this tab: no request
  $('lb-search').addEventListener('input', () => { mx.query = $('lb-search').value; mx.limit = LEADERBOARD_PAGE; renderLeaderboard(); });
  $('lb-more').addEventListener('click', () => { mx.limit += LEADERBOARD_PAGE; renderLeaderboard(); });
  // arrow keys move between the sort tabs
  $('board-tabs').addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = BOARDS.findIndex((b) => b.key === mx.board);
    mx.board = BOARDS[(i + step + BOARDS.length) % BOARDS.length].key;
    mx.limit = LEADERBOARD_PAGE;
    renderLeaderboard();
    $('board-tabs').querySelector(`[data-board="${mx.board}"]`)?.focus();
  });
  const box = $('matrix-plot-box');
  box.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') pickPoint(e); });
  box.addEventListener('click', pickPoint);
  box.addEventListener('pointerleave', () => { if (mxShown?.id !== mx.selected) showPoint(selectedPoint()); });
  // dialog
  $('matrix-form').addEventListener('submit', (e) => { e.preventDefault(); submitDot(); });
  $('matrix-form').addEventListener('input', () => { if (state.view && !state.demo) { mxError(null); previewSubmission(); } });
  $('mxd-remove').addEventListener('click', removeDot);
  $('mxd-start').addEventListener('click', () => { closeMatrixDialog(); goHome(); });
  $('matrix-dialog').addEventListener('click', (e) => {
    if (e.target === $('matrix-dialog') || e.target.closest('[data-mxd-close]')) closeMatrixDialog();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dialogOpen()) { e.preventDefault(); closeMatrixDialog(); }
  });
}

// ───────────────────────────── wiring ─────────────────────────────
function wire() {
  // progress segments
  $('progress').innerHTML = CARDS.map((c, i) => `<button type="button" data-index="${i}" aria-label="${c.name}" title="${c.name}"><i></i></button>`).join('');
  // mobile save sheet
  $('save-sheet-close')?.addEventListener('click', closeSaveSheet);
  $('save-sheet')?.addEventListener('click', (e) => { if (e.target === $('save-sheet')) closeSaveSheet(); });
  $('save-sheet-dl')?.addEventListener('click', () => {
    if (!pendingExport) return;
    saveBlob(pendingExport.blob, pendingExport.name);
    savedToast('2× PNG');
  });
  $('save-sheet-share')?.addEventListener('click', async () => {
    if (!pendingExport) return;
    try {
      const file = new File([pendingExport.blob], pendingExport.name, { type: 'image/png' });
      await navigator.share({ files: [file], title: 'LLM Wrapped 2026' });
      closeSaveSheet();
      savedToast('2× PNG');
    } catch (e) {
      if (e?.name !== 'AbortError') saveBlob(pendingExport.blob, pendingExport.name);
    }
  });
  $('progress').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-index]');
    if (b) go(Number(b.dataset.index));
  });
  $('prev').addEventListener('click', () => go(state.index - 1));
  $('next').addEventListener('click', () => go(state.index + 1));

  document.addEventListener('keydown', (e) => {
    if (!state.view || state.mode !== 'story' || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target.closest('input, textarea, select, [contenteditable]')) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { go(state.index + 1); e.preventDefault(); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { go(state.index - 1); e.preventDefault(); }
    else if (e.key === 'Home') { go(0); e.preventDefault(); }
    else if (e.key === 'End') { go(CARDS.length - 1); e.preventDefault(); }
  });

  // touch swipe on the stage
  let start = null;
  const stage = $('stage');
  stage.addEventListener('pointerdown', (e) => {
    // dragging the quiz slider is not a swipe
    start = e.pointerType !== 'mouse' && !e.target.closest('input, button') ? { x: e.clientX, y: e.clientY, t: e.timeStamp } : null;
  });
  stage.addEventListener('pointerup', (e) => {
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy) * 1.4 && e.timeStamp - start.t < 900) go(state.index + (dx < 0 ? 1 : -1));
    start = null;
  });
  stage.addEventListener('pointercancel', () => { start = null; });

  // theme, compass, mode
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="theme"]')) setTheme(state.theme === 'dark' ? 'light' : 'dark');
    const seg = e.target.closest('button[data-compass]');
    if (seg && state.view) {
      state.compass = seg.dataset.compass;
      render();
      syncHash();
    }
    const dl = e.target.closest('button[data-download]');
    if (dl) downloadCard(dl.dataset.download, dl);
    const peek = e.target.closest('.peek-card');
    if (peek) location.hash = `demo&card=${peek.dataset.card}`;
  });
  // quizzes
  $('quiz').addEventListener('input', syncRange);
  $('quiz').addEventListener('submit', (e) => {
    e.preventDefault();
    if ($('quiz-range')) settleQuiz(Number($('quiz-range').value));
  });
  $('quiz').addEventListener('click', (e) => {
    const pick = e.target.closest('button[data-guess]');
    if (pick) settleQuiz(pick.dataset.guess);
    else if (e.target.closest('[data-quiz-skip]')) settleQuiz(null);
  });

  $('mode').addEventListener('click', () => {
    state.mode = state.mode === 'studio' ? 'story' : 'studio';
    state.quizOff = true; // the studio shows every card, so nothing is left to guess
    shownIndex = -1;
    render();
    syncHash();
    window.scrollTo(0, 0);
  });

  // handle
  let handleTimer = 0;
  $('handle').addEventListener('input', () => {
    const raw = $('handle').value.trim();
    const handle = raw ? cleanHandle(raw) : null;
    $('handle').toggleAttribute('aria-invalid', !!raw && !handle);
    if (raw && !handle) return;
    if (handle) state.share.hd = handle;
    else delete state.share.hd;
    state.view = unpackShare(state.share);
    clearTimeout(handleTimer);
    handleTimer = setTimeout(() => { render(); syncHash(); }, 120);
  });
  $('handle').addEventListener('blur', () => { $('handle').value = state.view?.handle ?? ''; $('handle').removeAttribute('aria-invalid'); });

  $('copy-link').addEventListener('click', async () => {
    const enc = state.demo ? null : await encodeHash(state.share);
    copyText(`${location.origin}${location.pathname}#${enc ? `d=${enc}` : 'demo'}`, 'Link copied. The data lives after the #, so it never reaches a server.');
  });
  $('download').addEventListener('click', (e) => downloadCard(CARDS[state.index].id, e.currentTarget));
  $('download-all').addEventListener('click', (e) => downloadAll(e.currentTarget));

  // roast
  $('copy-roast').addEventListener('click', () => copyText(roastPromptFromFacts(state.view.year, roastFacts(state.view)), 'Roast prompt copied (summary stats only, no raw chats)'));
  $('paste-roast').addEventListener('click', () => {
    const panel = $('roast-panel');
    panel.hidden = !panel.hidden;
    $('paste-roast').setAttribute('aria-expanded', String(!panel.hidden));
    $('roast-clear').hidden = !state.view.agent;
    if (!panel.hidden) $('roast-input').focus();
  });
  $('roast-cancel').addEventListener('click', closeRoastPanel);
  $('roast-clear').addEventListener('click', () => {
    delete state.share.ag;
    state.view = unpackShare(state.share);
    closeRoastPanel();
    render();
    syncHash();
  });
  $('roast-panel').addEventListener('submit', (e) => {
    e.preventDefault();
    const help = $('roast-help');
    try {
      applyRoast($('roast-input').value);
      help.classList.remove('bad');
      help.textContent = 'Copy the roast prompt, give it to any agent, paste its JSON reply here. It stays in this tab and in your link.';
      $('roast-input').value = '';
      closeRoastPanel();
      render();
      syncHash();
    } catch (err) {
      help.classList.add('bad');
      help.textContent = err.message.replace(/^invalid roast: /, 'That roast was not accepted: ');
    }
  });

  // landing
  $('try-demo').addEventListener('click', () => { location.hash = 'demo'; });
  $('copy-command').addEventListener('click', () => copyText($('command-text').textContent, 'Command copied.'));
  $('open-export').addEventListener('click', () => $('file').click());
  $('copy-prompt').addEventListener('click', () => copyText(memoryPrompt(), 'Prompt copied. Send it to ChatGPT or Claude, then paste the reply here.'));
  const reply = $('reply-input');
  reply.addEventListener('input', () => {
    $('build-cards').classList.toggle('primary', reply.value.trim().length > 0);
    $('reply-error').hidden = true;
  });
  // a pasted reply that already reads as one goes straight to the cards
  reply.addEventListener('paste', () => setTimeout(() => { if (reply.value.trim()) buildFromReply(reply.value, { quiet: true }); }, 0));
  $('reply-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (reply.value.trim()) buildFromReply(reply.value);
    else {
      $('reply-error').textContent = 'Nothing pasted yet. Copy the prompt, send it to ChatGPT or Claude, and paste what it answers.';
      $('reply-error').hidden = false;
      reply.focus();
    }
  });
  $('file').addEventListener('change', () => { openFile($('file').files[0]); $('file').value = ''; });
  $('paste-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('paste-link').value.trim();
    const m = /(?:^|[#&?])d=([A-Za-z0-9_-]+)/.exec(text) ?? /^([A-Za-z0-9_-]{40,})$/.exec(text);
    if (!m) return notice('That does not look like an LLM Wrapped link. It should contain #d= followed by a long code.');
    location.hash = `d=${m[1]}`;
  });
  $('home').addEventListener('click', (e) => {
    e.preventDefault();
    goHome();
  });
  wireMatrix();

  // drag and drop anywhere
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; $('dropzone').hidden = false; e.preventDefault(); } });
  addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; $('dropzone').hidden = true; } });
  addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    $('dropzone').hidden = true;
    openFile(e.dataTransfer.files[0]);
  });

  // keep the artboards fitted
  let raf = 0;
  const fitter = new ResizeObserver(() => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      if (!state.view) return;
      if (state.mode === 'story') fitStage();
      else resizeStudio();
    });
  });
  fitter.observe(document.documentElement);
  fitter.observe($('stage')); // the dock and the caption change height from card to card
  fitter.observe($('note'));

  addEventListener('hashchange', route);
  addEventListener('popstate', route);
}

// ───────────────────────────── boot ─────────────────────────────
// the cards carry their own stylesheet: the same text is inlined into every exported PNG
document.head.appendChild(Object.assign(document.createElement('style'), { id: 'card-css', textContent: CARD_CSS }));
wire();
for (const b of document.querySelectorAll('[data-action="theme"]')) b.setAttribute('aria-pressed', String(state.theme === 'dark'));
// text is measured to fit, so the first paint waits for the real fonts
await Promise.all([document.fonts.load("800 20px 'Archivo'"), document.fonts.load("italic 500 20px 'Archivo'"), document.fonts.load("500 12px 'Martian Mono'")]).catch(() => {});
await route({ initial: true });
document.documentElement.dataset.ready = 'true';
inlineFontCss().catch(() => {}); // warm the exporter's font cache; a failure is reported on the first download
