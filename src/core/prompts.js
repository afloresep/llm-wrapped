// GENERATED from src/prompts.mjs by scripts/sync-web.mjs. Do not edit: change the source and re-run.
// Privacy-safe prompt personality audit. Prompt text is scanned in memory and only COUNTS are
// returned: no prompt text, no excerpts, no per-prompt records.
import { localDay, localHour, localWeekday, bump } from './util.js';

// ----------------------------------------------------------------------------- dedupe
const DEDUPE_CROSS_STORE_MS = 60_000;
const DEDUPE_SAME_STORE_MS = 20_000;
const storeOf = (src) => (src.startsWith('t3_') ? 't3' : src);

/**
 * One prompt recorded by two stores (T3 + Claude CLI history, Codex session + Codex history) counts
 * once: same text within 60 s in a different store, or within 20 s in the same store.
 * The same short prompt typed again later stays a separate prompt.
 */
export function dedupePrompts(prompts) {
  const last = new Map(); // text -> Map(store -> ts)
  const uniq = [];
  const rawBySource = {};
  const sorted = prompts
    .map((p, i) => ({ p, i, text: p.text.trim() }))
    .sort((a, b) => a.p.ts - b.p.ts || a.i - b.i);
  for (const { p, text } of sorted) {
    rawBySource[p.src] = (rawBySource[p.src] ?? 0) + 1;
    const store = storeOf(p.src);
    let seen = last.get(text);
    if (!seen) last.set(text, (seen = new Map()));
    let dup = false;
    for (const [st, t] of seen) {
      if (p.ts - t <= (st === store ? DEDUPE_SAME_STORE_MS : DEDUPE_CROSS_STORE_MS)) dup = true;
    }
    seen.set(store, p.ts);
    if (!dup) uniq.push({ ts: p.ts, text, src: p.src, session: p.session ?? null });
  }
  return { uniq, rawBySource };
}

// ----------------------------------------------------------------------------- text normalisation
/** Lowercase and strip accents, but keep ñ so "coño" never collapses into the harmless "cono". */
export function flat(s) {
  if (!/[^\u0000-\u007f]/.test(s)) return s.toLowerCase();
  return s
    .normalize('NFC')
    .toLowerCase()
    .replaceAll('ñ', '\u0000')
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .replaceAll('\u0000', 'ñ');
}

const FLAT_CACHE = new WeakMap();
/** flat(p.text), computed once per prompt object. */
function flatOf(p) {
  let f = FLAT_CACHE.get(p);
  if (f === undefined) FLAT_CACHE.set(p, (f = flat(p.text)));
  return f;
}

const FENCED_CODE = /```[\s\S]*?(?:```|$)/g;
const INLINE_CODE = /`[^`\n]*`/g;
const URL = /https?:\/\/\S+/g;
const CODE_ISH = /[/\\_=<>{}[\]()#@$|;]/; // a token containing any of these is a path, identifier or code
const DOTTED = /(?<![\p{L}\p{N}_])[\p{L}\p{N}_]+\.[\p{L}\p{N}_]+(?![\p{L}\p{N}_])/gu; // file.ext, module.attr

/** Lowercased text without code, URLs, paths and identifier-like tokens: what is left is prose. */
function proseOnly(text) {
  let raw = text.normalize('NFC').toLowerCase();
  if (raw.includes('`')) raw = raw.replace(FENCED_CODE, ' ').replace(INLINE_CODE, ' ');
  if (raw.includes('http')) raw = raw.replace(URL, ' ');
  const kept = [];
  for (const tok of raw.split(/\s+/)) {
    if (!tok || CODE_ISH.test(tok)) continue;
    kept.push(tok.includes('.') ? tok.replace(DOTTED, ' ') : tok);
  }
  return kept.join(' ');
}
const WORD = /[a-zñßçàèìòùâêîôûäöü']+/g;
const words = (s) => new Set(s.split(/\s+/).filter(Boolean));

// Spanish markers. STRONG = not an English word and not a common identifier. WEAK = real Spanish
// function words that also show up in English/code ("en" locale, "de novo", "y" axis...): they only
// count once a prompt already has a strong marker.
const ES_STRONG = words(`que para como esto pero quiero puedes hacer una por los las del este esta estos estas eso esa ese
hay tiene tengo tienes puedo necesito vamos ahora bien muy mas tambien porque cuando donde entonces pues vale gracias
hola asi aqui ahi todo todos toda todas nada algo otra otro mismo hazlo haz dame dime mira creo sabes estoy estamos
estan seria deberia debe hace falta sobre entre desde hasta ya quiere quieres podrias puede pueden hecho hago voy vas
tiempo cosa cosas ejemplo sigue continua dale venga bueno perfecto genial listo claro adelante revisa ejecuta prueba
añade quita borra cambia arregla crea pon explica explicame cual cuales quien cuanto cuantos ademas aunque mientras
solo siempre nunca mejor peor mucho mucha muchos poco nuevo nueva ahorita luego despues antes tampoco ningun ninguna
usar usa usando funciona funcionan sale salen archivo archivos codigo datos modelo resultado resultados
cono esta`);
const ES_WEAK = words('el la es en de se lo me mi tu su le nos un al y o ni si sin con no a te he ha son fue era ser');
const EN_MARK = words(`the and is are this that with for you can to of it in we what how why not should please make have do
does be on from but if so there i my use need want let now also just when which would could will was all an as at by
or they them then than these those your our its into out up about dont im ive its yes ok okay continue go ahead
commit push run check test add remove update read write show try again fix done good great thanks yep nope proceed
merge review implement create delete change look see think plan start stop here next more new file code any some
only still where who been has had were did get got give tell explain using instead because before after while without
both each one two first last same other another work works working doesnt isnt cant didnt wont whats thats lets
actually really maybe sure right wrong better best much many very too most whys`);
const OTHER_LANG = {
  fr: words("je vous nous c'est dans avec pourquoi merci bonjour etre cette mais tres aussi oui pas pour les des est une"),
  de: words('und ist nicht ich mit fur auf eine wir auch bitte danke kannst warum wie das der oder aber noch nur wenn'),
  it: words('che non sono questo anche perche grazie della gli puoi fare cosa nel piu come per una'),
  pt: words('nao voce isso obrigado uma tambem muito entao fazer pode esta com para por mas'),
  ca: words('amb aixo pero els gracies pots vull aquest fer tambe molt com per una'),
};
const OTHER_STRONG = {
  fr: words('je vous nous dans avec pourquoi merci bonjour cette tres aussi oui'),
  de: words('und ist nicht ich mit fur auf eine wir auch bitte danke kannst warum oder aber'),
  it: words('che sono questo anche perche grazie della gli puoi'),
  pt: words('nao voce isso obrigado tambem muito entao fazer'),
  ca: words('amb aixo els gracies pots vull aquest'),
};

const countChars = (s, chars) => {
  let n = 0;
  for (const ch of s) if (chars.includes(ch)) n++;
  return n;
};

// one lookup per word: bit flags for every marker list a word belongs to
const LANGS = Object.keys(OTHER_LANG);
const F_ES_STRONG = 1;
const F_ES_WEAK = 2;
const F_EN = 4;
const otherStrongBit = (i) => 8 << (2 * i);
const otherAnyBit = (i) => 16 << (2 * i);
const WORD_FLAGS = new Map();
{
  const flag = (set, bit) => {
    for (const w of set) WORD_FLAGS.set(w, (WORD_FLAGS.get(w) ?? 0) | bit);
  };
  flag(ES_STRONG, F_ES_STRONG);
  flag(ES_WEAK, F_ES_WEAK);
  flag(EN_MARK, F_EN);
  LANGS.forEach((lg, i) => {
    flag(OTHER_STRONG[lg], otherStrongBit(i));
    flag(OTHER_LANG[lg], otherAnyBit(i));
  });
}

/** -> label: en | es | mixed | other:<xx> | command | no_signal. */
export function detectLanguage(text) {
  const t = text.trim();
  if (t.startsWith('/') && !t.includes('\n') && t.split(/\s+/).length <= 3) return 'command';
  const raw = proseOnly(t);
  let nWords = 0;
  let strong = 0;
  let weak = 0;
  let en = 0;
  const otherStrong = new Array(LANGS.length).fill(0);
  const otherRest = new Array(LANGS.length).fill(0);
  for (const m of flat(raw).match(WORD) ?? []) {
    const w = m.replace(/^'+|'+$/g, '').replaceAll("'", '');
    if (!w) continue;
    nWords++;
    const f = WORD_FLAGS.get(w);
    if (!f) continue;
    if (f & F_ES_STRONG) strong++;
    if (f & F_ES_WEAK) weak++;
    if (f & F_EN) en++;
    if (f >= 8) {
      for (let i = 0; i < LANGS.length; i++) {
        if (f & otherStrongBit(i)) otherStrong[i]++;
        else if (f & otherAnyBit(i)) otherRest[i]++;
      }
    }
  }
  if (!nWords) return 'no_signal';
  const marks = strong >= 1 ? countChars(raw, '¿¡ñáéíóú') : 0;
  const es = strong + (strong >= 1 ? weak : 0) + Math.min(marks, 3);
  let best = null;
  LANGS.forEach((lg, i) => {
    if (otherStrong[i] >= 3) {
      const score = otherStrong[i] + otherRest[i];
      if (!best || score > best[1]) best = [lg, score];
    }
  });
  if (best && best[1] > es && best[1] > en) return `other:${best[0]}`;
  if (strong === 0 && en === 0) return 'no_signal';
  if (strong === 0) return 'en';
  if (en === 0) return 'es';
  if (es >= 2 && en >= 2 && Math.min(es, en) / Math.max(es, en) >= 0.35) return 'mixed';
  if (es > en) return 'es';
  return 'en'; // a single Spanish marker inside an English prompt is noise
}

// ----------------------------------------------------------------------------- word lists
const rx = (p) => new RegExp(p, 'gi');
const count = (re, s) => {
  re.lastIndex = 0;
  let n = 0;
  while (re.exec(s)) n++;
  return n;
};

/**
 * Like rx, but the match may not be part of an identifier, a file name or a lint rule:
 * "no-useless-escape", "dumb-init", "trash.py" and ".trash/" are not insults.
 */
const bare = (alts) => new RegExp('(?<![\\w/-]|\\w\\.)(?:' + alts + ')(?![\\w]|[./-]\\w)', 'gi');

// The swear jar: a FIXED allowlist. Only these keys can ever reach the output, never prompt text.
// [key, language, tier, regex on accent-stripped prose, context needed: false | 'es' | 'de']
// tier: "strong" = profanity, "mild" = insult / minced oath. Several rows may share one key.
const SWEAR_TERMS = [
  // ---- English
  ['fuck', 'en', 'strong', rx('\\b(?:mother|mutha|cluster)?f+u+c+k+\\w*\\b|\\bfk(?:n|ing|in)\\b'), false],
  // bare "tf" is TensorFlow / Terraform far more often than an oath: it only counts in "what tf", "tf is this"...
  ['wtf', 'en', 'strong', rx('\\bwtf+\\b|\\b(?:what|why|how|who|where|when)\\s+tf\\b|\\btf\\s+(?:is\\s+(?:this|that|wrong|going|happening)|are\\s+you|did\\s+you|you\\b|bro\\b|man\\b|dude\\b)'), false],
  ['stfu', 'en', 'strong', rx('\\bstfu\\b'), false],
  ['lmfao', 'en', 'strong', rx('\\blmf+ao+\\b'), false],
  ['ffs', 'en', 'strong', rx('\\bffs\\b'), false],
  ['fml', 'en', 'strong', rx('\\bfml\\b'), false],
  ['omfg', 'en', 'strong', rx('\\bomfg\\b'), false],
  ['shit', 'en', 'strong', rx('\\b(?:horse|dip|ape|bat)?shit\\w*\\b'), false],
  ['bullshit', 'en', 'strong', rx('\\bbullshit\\w*\\b'), false],
  ['bitch', 'en', 'strong', rx('\\bbitch(?:es|ing|y)?\\b'), false],
  ['ass', 'en', 'strong', bare('(?:dumb|jack|smart)?ass(?:es)?'), false],
  ['asshole', 'en', 'strong', rx('\\bassholes?\\b'), false],
  ['damn', 'en', 'mild', rx('\\b(?:god)?damn(?:ed|it)?\\b|\\bdammit\\b'), false],
  // "hell" only as an oath ("what the hell", "hell no"): never the bare word
  ['hell', 'en', 'mild', rx('\\b(?:the|bloody|oh)\\s+hell\\b|\\bhell\\s+no+\\b'), false],
  ['crap', 'en', 'mild', bare('crap(?:py|pier|piest)?'), false],
  ['bastard', 'en', 'mild', rx('\\bbastards?\\b'), false],
  ['pissed', 'en', 'mild', rx('\\bpiss(?:ed|ing)?\\b'), false],
  ['sucks', 'en', 'mild', bare('suck(?:s|ed|ing)?'), false],
  ['moron', 'en', 'mild', bare('moron(?:s|ic)?'), false],
  ['idiot', 'en', 'mild', bare('idiot(?:s|ic)?'), false],
  ['stupid', 'en', 'mild', bare('stupid(?:ly|ity)?'), false],
  ['dumb', 'en', 'mild', bare('dumb(?:er|est)?'), false],
  ['useless', 'en', 'mild', bare('useless'), false],
  ['garbage', 'en', 'mild', bare('garbage(?!\\s*collect)'), false],
  // "move it to the trash" and "trash icon" are not insults
  ['trash', 'en', 'mild', bare('(?<!\\b(?:to|in|into|from|empty|the|a|my|your|our)\\s)trashy?(?!\\s+(?:can|bin|icon|folder|button|dir|directory)\\b)'), false],
  ['pathetic', 'en', 'mild', bare('pathetic(?:ally)?'), false],
  ['clown', 'en', 'mild', bare('clowns?|clownery'), false],
  // ---- Spanish
  ['joder', 'es', 'strong', rx('\\bjod(?:er|ido|ida|idos|idas|iendo|e|en)\\b'), false],
  ['mierda', 'es', 'strong', rx('\\bmierdas?\\b'), false],
  ['coño', 'es', 'strong', rx('\\bcoñ[oa]s?\\b'), false],
  ['coño', 'es', 'strong', rx('\\bcono\\b'), 'es'],
  ['hostia', 'es', 'strong', rx('\\bhostias?\\b'), false],
  ['hostia', 'es', 'strong', rx('\\bostias?\\b'), 'es'],
  ['puta', 'es', 'strong', rx('\\bhijo\\s*(?:de\\s*)?putas?\\b|\\bhijueputa\\b|\\bhdp\\b|\\bput(?:a|o|as|os|ada|adas|isimo|isima)\\b'), false],
  ['cabrón', 'es', 'strong', rx('\\bcabron(?:es|a|as)?\\b'), false],
  ['cojones', 'es', 'strong', rx('\\bcojon(?:es|udo|uda)\\b'), false],
  ['gilipollas', 'es', 'strong', rx('\\bgilipoll(?:as|ez|eces)\\b'), false],
  ['carajo', 'es', 'strong', rx('\\bcaraj[oa]s?\\b'), false],
  ['verga', 'es', 'strong', rx('\\bvergas?\\b'), false],
  ['chingar', 'es', 'strong', rx('\\bching(?:a|as|an|ar|on|ona|ad[ao]s?)\\b'), false],
  ['pinche', 'es', 'strong', rx('\\bpinches?\\b'), false],
  ['pendejo', 'es', 'strong', rx('\\bpendej[oa]s?\\b|\\bpendejadas?\\b'), false],
  ['boludo', 'es', 'strong', rx('\\bbolud[oa]s?\\b'), false],
  ['pelotudo', 'es', 'strong', rx('\\bpelotud[oa]s?\\b'), false],
  ['culero', 'es', 'strong', rx('\\bculer[oa]s?\\b'), false],
  ['no mames', 'es', 'strong', rx('\\bno\\s+mam(?:es|en)\\b'), false],
  ['me cago', 'es', 'strong', rx('\\bme\\s+cago\\b|\\bcagadas?\\b|\\bcagarla\\b'), false],
  ['culo', 'es', 'strong', rx('\\bculo\\b'), 'es'],
  ['maldita sea', 'es', 'mild', rx('\\bmaldit[oa]s?\\b'), false],
  ['estúpido', 'es', 'mild', rx('\\bestupid[oa]s?\\b'), false],
  ['idiota', 'es', 'mild', rx('\\bidiotas?\\b'), false],
  ['tonto', 'es', 'mild', rx('\\btont[oa]s?\\b|\\btonteria\\b'), 'es'],
  ['imbécil', 'es', 'mild', rx('\\bimbecil(?:es)?\\b'), false],
  // ---- French (bare "con" is Spanish "with" and a code variable: skipped)
  ['putain', 'fr', 'strong', rx('\\bputain\\b'), false],
  ['merde', 'fr', 'strong', rx('\\bmerde\\b|\\bmerdique\\b'), false],
  ['bordel', 'fr', 'strong', rx('\\bbordel\\b'), false],
  ['connard', 'fr', 'strong', rx('\\bconnards?\\b|\\bconnasses?\\b'), false],
  ['enculé', 'fr', 'strong', rx('\\bencul(?:e|es|er)\\b'), false],
  ['fait chier', 'fr', 'strong', rx('\\bfai(?:t|s)\\s+chier\\b'), false],
  ['salaud', 'fr', 'strong', rx('\\bsalauds?\\b'), false],
  ['nique', 'fr', 'strong', bare('nique[rz]?'), false],
  // ---- German (bare "mist" is English weather: it needs a German prompt or a German phrase)
  ['scheiße', 'de', 'strong', rx('\\bschei(?:ß|ss)[a-zß]*'), false],
  ['arschloch', 'de', 'strong', rx('\\barschl(?:och|ocher)\\b'), false],
  ['fick', 'de', 'strong', rx('\\bfick(?:en|t|e)?\\b|\\bgefickt\\b'), false],
  ['kacke', 'de', 'strong', rx('\\bkacke\\b'), false],
  ['verdammt', 'de', 'mild', rx('\\bverdammt(?:e|er|es|en)?\\b'), false],
  ['vollidiot', 'de', 'mild', rx('\\bvollidiot(?:en)?\\b'), false],
  ['mist', 'de', 'mild', rx('\\b(?:so|was\\s+fur)\\s+ein\\s+mist\\b|\\bverdammter\\s+mist\\b'), false],
  ['mist', 'de', 'mild', rx('\\bmist\\b'), 'de'],
  // ---- Portuguese
  ['porra', 'pt', 'strong', rx('\\bporra\\b'), false],
  ['caralho', 'pt', 'strong', rx('\\bcaralh[oa]s?\\b'), false],
  ['merda', 'pt', 'strong', rx('\\bmerdas?\\b'), false],
  ['foda', 'pt', 'strong', rx('\\bfod(?:a|as|er|ido|ida|eu|ase)\\b'), false],
  ['bosta', 'pt', 'strong', rx('\\bbostas?\\b'), false],
  ['desgraça', 'pt', 'mild', rx('\\bdesgrac(?:a|as|ado|ada)\\b'), false],
  ['cacete', 'pt', 'mild', rx('\\bcacete\\b'), false],
  // ---- Italian
  ['cazzo', 'it', 'strong', rx('\\bcazz(?:o|i|ata|ate)\\b'), false],
  ['vaffanculo', 'it', 'strong', rx('\\b(?:vaf)?fanculo\\b'), false],
  ['stronzo', 'it', 'strong', rx('\\bstronz(?:o|a|i|e|ata|ate)\\b'), false],
  ['minchia', 'it', 'strong', rx('\\bminchi[ae]\\b'), false],
  ['coglione', 'it', 'strong', rx('\\bcoglion[ei]\\b'), false],
];
export const SWEAR_LANGS = ['en', 'es', 'fr', 'de', 'pt', 'it'];
/** One cheap scan that says whether ANY pattern of a list can match: skips the per-term scans for most prompts. */
const anyOf = (regexes) => new RegExp(regexes.map((r) => '(?:' + r.source + ')').join('|'), 'i');
// Prescreen: every pattern above contains one of these single-word stems at a word start, so one
// cheap scan rules out most prompts before the per-term scans. The test suite checks, with one
// sample per key, that no term is hidden by a missing stem.
const SWEAR_STEMS = [
  '(?:mother|mutha|cluster)?f+u+c+k|fk(?:n|ing|in)\\b|wtf|tf\\b|stfu|lmf+ao|ffs\\b|fml\\b|omfg|(?:horse|dip|ape|bat|bull)?shit|bitch',
  '(?:dumb|jack|smart)?ass(?:es|holes?)?\\b|(?:god)?damn|dammit|hell\\b|crap|bastard|piss|suck|moron|idiot|stupid|dumb|useless|garbage|trash|pathetic|clown',
  'jod|mierda|coñ|cono\\b|h?ostia|hijueputa|hijoputas?\\b|hdp\\b|put(?:a|o|as|os|ada|adas|isimo|isima)\\b|cabron|cojon|gilipoll|caraj|verga|ching|pinche|pendej',
  'bolud|pelotud|culer|mam(?:es|en)\\b|cag(?:o|adas?|arla)\\b|culo\\b|maldit|estupid|tont|imbecil',
  'putain|merd|bordel|conna|encul|chier\\b|salaud|nique',
  'schei(?:ß|ss)|arschl|fick|gefickt|kacke|verdammt|vollidiot|mist\\b',
  'porra\\b|caralh|fod(?:a|as|er|ido|ida|eu|ase)\\b|bosta|desgrac|cacete',
  'cazz|(?:vaf)?fanculo|stronz|minchi|coglion',
];
const ANY_SWEAR = new RegExp('\\b(?:' + SWEAR_STEMS.join('|') + ')', 'i');
const SWEAR_BY_KEY = new Map();
for (const [key, lg, tier] of SWEAR_TERMS) if (!SWEAR_BY_KEY.has(key)) SWEAR_BY_KEY.set(key, { lg, tier });
// spellings of one oath: they count as a single word when deciding whether a prompt LISTS swear words
const SWEAR_FAMILY = { wtf: 'fuck', stfu: 'fuck', lmfao: 'fuck', ffs: 'fuck', fml: 'fuck', omfg: 'fuck', bullshit: 'shit', asshole: 'ass' };

const POLITE_TERMS = [
  ['please', 'en', rx('\\b(?:please|pls|plz|plis)\\b')],
  ['por favor', 'es', rx('\\bpor\\s+favor\\b|\\bporfa(?:vor)?\\b|\\bporfis\\b')],
  ['thanks', 'en', rx('\\bthank\\w*\\b|\\bthx\\b')],
  ['gracias', 'es', rx('\\bgracias\\b')],
  ['sorry', 'en', rx('\\bsorry\\b')],
  ['perdón', 'es', rx('\\bperdon(?:a|ame)?\\b|\\blo\\s+siento\\b|\\bdisculpa\\w*\\b')],
];
// mode: false = always, true = only inside a Spanish prompt, or a named special case
const FRUSTRATION_TERMS = [
  ['why', 'en', rx('\\bwhy\\b'), false],
  ['por qué', 'es', rx('\\bpor\\s+que\\b'), 'por_que'],
  ['fix', 'en', rx('\\bfix(?:e[sd]|ing)?\\b'), false],
  ['arregla', 'es', rx('\\barregl(?:a|ar|alo|ala|ame|e|es|en|ado|ada)\\b|\\bcorrig(?:e|elo|ela)\\b|\\bcorregir\\b'), false],
  ['still', 'en', rx('\\bstill\\b'), false],
  ['todavía/aún', 'es', rx('\\btodavia\\b'), 'aun'],
  ['wrong', 'en', rx('\\bwrong(?:ly)?\\b'), false],
  ['mal', 'es', rx('\\bmal\\b'), true],
  ['wait', 'en', rx('\\bwait\\b'), false],
  ['espera', 'es', rx('\\bespera(?:te)?\\b'), true],
  ['again', 'en', rx('\\bagain\\b'), false],
  ['otra vez', 'es', rx('\\botra\\s+vez\\b|\\bde\\s+nuevo\\b'), false],
  ['broken', 'en', rx('\\bbroken?\\b'), false],
  ['roto', 'es', rx('\\brot[oa]s?\\b'), true],
  ['stop', 'en', rx('\\bstop\\b'), false],
  ['para (imperative)', 'es', rx('(?:^|[.!?¡\\n]\\s*)para(?=\\s*(?:[.!,;]|$|ya\\b|un\\s+momento|ahi\\b))'), true],
  ['actually', 'en', rx('\\bactually\\b'), false],
  ['en realidad', 'es', rx('\\ben\\s+realidad\\b'), false],
];
const ANY_POLITE = anyOf(POLITE_TERMS.map((t) => t[2]));
const ANY_FRUSTRATION = anyOf(FRUSTRATION_TERMS.map((t) => t[2]));
const POR_QUE_ACC = /\bpor\s+qué(?![\p{L}\p{N}_])/giu;
const AUN_ACC = /(?<![\p{L}\p{N}_])aún(?![\p{L}\p{N}_])/giu;
const NO_LEAD = /^\s*no+\b/i;
const NO_ANY = rx('\\bno\\b');

const CORE_POLITE = ['please', 'por favor', 'thanks', 'gracias'];
const CORE_FRUSTRATION = ['why', 'por qué', 'fix', 'arregla', 'still', 'todavía/aún'];
/** Mid-flight corrections: the user steering the agent instead of letting it run. */
const STEERING = ['actually', 'en realidad', 'wait', 'espera', 'stop', 'para (imperative)', 'no (leading)'];

// Domain signal for the nerd-vs-SaaS axis: fixed vocabularies, aggregate hit counts only.
const DOMAIN = {
  science: rx(
    '\\b(?:cuda|pytorch|torch|models?|papers?|datasets?|benchmark\\w*|algorithm\\w*|gpus?|chem\\w*|molecul\\w*|kernels?|sql|docker|pipelines?|experiment\\w*|tensor\\w*|gradient\\w*|embedding\\w*|numpy|arxiv|slurm|compiler\\w*)\\b',
  ),
  saas: rx(
    '\\b(?:landing|stripe|saas|pricing|tailwind|sign-?up|seo|funnels?|marketing|dashboards?|next\\.?js|viral|tweets?|waitlist|checkout|subscriptions?|onboarding|conversions?|growth)\\b',
  ),
};

/** Which domain vocabularies a piece of text hits: { science: n, saas: n } (occurrence counts). */
export function domainHits(text) {
  const f = flat(text).replace(/[_\-./]+/g, ' ');
  return { science: count(DOMAIN.science, f), saas: count(DOMAIN.saas, f) };
}

/** A prompt that talks ABOUT swear words (lists them) rather than using them. */
const META_TALK = /\bswear\w*|\bprofan\w+|\bcurs(?:e|es|ing)\b|\bcuss\w*|\bexpletives?\b|\binsult\w*|\bpalabrotas?\b|\bgroserias?\b/i;

/** Prompt text without fenced code, inline code and URLs: swears and yells are counted in prose only. */
function stripCode(text) {
  let s = text;
  if (s.includes('`')) s = s.replace(FENCED_CODE, ' ').replace(INLINE_CODE, ' ');
  if (s.includes('http')) s = s.replace(URL, ' ');
  return s;
}

const ALL_CONTEXTS = { es: true, de: true };

/**
 * Allowlisted swear words used in one prompt -> [[key, occurrences], ...].
 * @param {string} text  the prompt
 * @param {string} f     flat(text)
 * @param {{es?: boolean, de?: boolean}} ctx  languages the prompt is written in (unlocks ambiguous forms)
 */
function swearKeys(text, f, ctx) {
  if (!ANY_SWEAR.test(f)) return [];
  const prose = text.includes('`') || f.includes('http') ? flat(stripCode(text)) : f;
  const found = new Map();
  for (const [key, , , re, need] of SWEAR_TERMS) {
    if (need && !ctx[need]) continue;
    const k = count(re, prose);
    if (k) found.set(key, (found.get(key) ?? 0) + k);
  }
  return [...found];
}

/**
 * Meta-prompts name the audited words (e.g. a prompt asking "count how often I say X, Y, Z") and
 * would be counted as swearing. A prompt is meta when it talks about swear words AND lists two or
 * more distinct profanities (or four or more distinct listed words of any tier); every prompt of
 * that same session/thread is then left out of the word audit.
 * @returns {Set<number>} indexes into `uniq` to exclude
 */
export function findMetaPrompts(uniq) {
  const sessions = new Set();
  const excluded = new Set();
  uniq.forEach((p, i) => {
    const f = flatOf(p);
    if (!META_TALK.test(f)) return;
    const keys = swearKeys(p.text, f, ALL_CONTEXTS).map(([key]) => key);
    const profanities = new Set(keys.filter((k) => SWEAR_BY_KEY.get(k).tier === 'strong').map((k) => SWEAR_FAMILY[k] ?? k));
    if (profanities.size < 2 && keys.length < 4) return;
    excluded.add(i);
    if (p.session) sessions.add(p.session);
  });
  if (sessions.size) {
    uniq.forEach((p, i) => {
      if (p.session && sessions.has(p.session)) excluded.add(i);
    });
  }
  return excluded;
}

// ----------------------------------------------------------------------------- volume + rhythm stats
const V1_WORDS = {
  please: rx('\\b(?:please|pls|plz|por favor|porfa)\\b'),
  thanks: rx('\\b(?:thank\\w*|thx|gracias)\\b'),
  swears: rx('\\b(?:fuck\\w*|shit\\w*|wtf|damn\\w*|crap|mierda|joder|hostia|puta\\w*|bullshit)\\b'),
  fix: rx('\\bfix\\w*\\b'),
  wait: rx('\\bwait\\b'),
  actually: rx('\\bactually\\b'),
  why: rx('\\bwhy\\b'),
  sorry: rx('\\b(?:sorry|perdon)\\b'),
  again: rx('\\bagain\\b'),
  still: rx('\\bstill\\b'),
  ultrathink: rx('\\bultrathink\\b'),
};
const ANY_V1 = anyOf(Object.values(V1_WORDS));
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const codePoints = (s) => s.length - (s.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0);
const pct = (a, b, digits = 2) => {
  const f = 10 ** digits;
  return b ? Math.round((100 * a * f) / b) / f : 0;
};

/** At least 8 letters, more than 80% of them upper case. */
function isShouting(t) {
  let letters = 0;
  let upper = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c >= 65 && c <= 90) {
      letters++;
      upper++;
    } else if (c >= 97 && c <= 122) {
      letters++;
    } else if (c > 127) {
      const ch = t[i];
      const lo = ch.toLowerCase();
      const up = ch.toUpperCase();
      if (lo !== up) {
        letters++;
        if (ch === up) upper++;
      }
    }
  }
  return letters >= 8 && upper / letters > 0.8;
}

// ----------------------------------------------------------------------------- reflexes
// Whole-prompt commands. STRICT allowlist: a prompt counts only when its entire normalised text
// equals one of these generic phrases, so nothing a user typed can reach the output.
const COMMAND_VARIANTS = {
  yes: ['yes', 'y', 'yeah', 'yep', 'yup', 'si'],
  no: ['no', 'n', 'nope'],
  continue: ['continue', 'keep going', 'go on', 'carry on'],
  go: ['go', 'go ahead'],
  ok: ['ok', 'okay', 'k'],
  fix: ['fix', 'fix it', 'fix this'],
  commit: ['commit'],
  push: ['push'],
  'commit and push': ['commit and push', 'commit & push'],
  'try again': ['try again', 'retry'],
  'do it': ['do it'],
  'looks good': ['looks good', 'lgtm'],
  'ship it': ['ship it'],
  done: ['done'],
  next: ['next'],
  run: ['run', 'run it'],
  test: ['test', 'run tests', 'run the tests'],
  thanks: ['thanks', 'thank you', 'thx', 'gracias'],
  proceed: ['proceed'],
  approved: ['approved'],
  please: ['please'],
  undo: ['undo'],
  stop: ['stop'],
  wait: ['wait'],
  help: ['help'],
};
const COMMANDS = new Map();
for (const [phrase, variants] of Object.entries(COMMAND_VARIANTS)) for (const v of variants) COMMANDS.set(v, phrase);
const COMMAND_MAX_CHARS = 24;

/** The canonical allowlisted command a whole prompt amounts to ("Yes!!" -> "yes"), or null. */
export function shortCommand(text) {
  if (text.length > COMMAND_MAX_CHARS) return null;
  const norm = flat(text.trim()).replace(/[\s.!]+$/, '').replace(/\s+/g, ' ');
  return COMMANDS.get(norm) ?? null;
}

const SHORT_PROMPT = /^\S+(?:\s+\S+){0,2}$/; // one to three words
const APOLOGY = /\b(?:sorry|my\s+bad|apologi[sz]e|apologies|perdon(?:a|ame)?|lo\s+siento|desculp[ae]|desolee?|tut\s+mir\s+leid)\b/i;
const ROLLBACK = /\b(?:undo|revert(?:s|ed|ing)?|rollback|roll(?:ed|ing)?\s+back|git\s+reset|you\s+broke|broke\s+it|restor(?:e|es|ed|ing)|go\s+back\s+to)\b/i;
const RETRY_LOOP = /\b(?:still|wrong|again|didn'?t\s+work|did\s+not\s+work|doesn'?t\s+work|does\s+not\s+work|not\s+working)\b/i;
const PANIC = /[?!]{3,}/;

// ALL-CAPS yelling: three or more shouted words in a row ("STOP DOING THAT").
// HARD tokens (acronyms, HTTP verbs, log levels, SQL keywords) are never a shout.
// SOFT tokens are English words that double as keywords: they only count in a run with no HARD token.
// A run with two or more SQL keywords is a query, whatever else is in it.
const CAPS_SQL = words(
  'SELECT FROM WHERE JOIN INSERT INTO VALUES TABLE COLUMN VARCHAR HAVING DISTINCT UNION EXISTS CASCADE CONSTRAINT PRIMARY FOREIGN REFERENCES NULL',
);
const CAPS_HARD = words(
  'SQL API JSON HTML CSS HTTP HTTPS URL URI CLI GPU CPU RAM LLM SDK IDE CSV XML YAML TOML PDF PNG SVG UTF ASCII ' +
    'TODO FIXME README SSH TCP UDP DNS AWS GCP JWT ORM CRUD REST RPC MCP CUDA TRUE FALSE GET POST PUT PATCH ' +
    'INFO WARN WARNING ERROR DEBUG FATAL TRACE',
);
const CAPS_SOFT = words(
  'AND NOT DELETE UPDATE CREATE ALTER DROP INDEX GROUP ORDER LIMIT OFFSET COUNT LIKE CASE WHEN THEN ELSE END ' +
    'KEY DEFAULT SET WITH LEFT RIGHT INNER OUTER FULL ADD ALL ANY BETWEEN DESC ASC UNIQUE BEGIN COMMIT ROLLBACK VIEW',
);
const YELL_PRESCREEN = /[A-Z]{3}/;
const YELL_MAX_CHARS = 2000; // longer prompts are pasted documents, where capitals are headings and licences
const CODE_LINE = /[=_/\\{}<>$|]|::/;
const SHOUTED = /^[A-Z]+(?:'[A-Z]+)?$/;
const YELL_WORDS = 3;

/** True when a prompt holds >= 3 consecutive upper-case words of >= 3 ASCII letters, outside code. */
export function isYelling(text) {
  if (text.length > YELL_MAX_CHARS || !YELL_PRESCREEN.test(text)) return false;
  for (const line of stripCode(text).split('\n')) {
    if (!YELL_PRESCREEN.test(line) || CODE_LINE.test(line) || /^\s*[#>]/.test(line)) continue;
    // one run = consecutive upper-case tokens
    let plain = 0;
    let soft = 0;
    let hard = 0;
    let sql = 0;
    const shouted = () => sql < 2 && plain + (hard || sql ? 0 : soft) >= YELL_WORDS;
    for (const tok of line.split(/\s+/)) {
      const w = tok.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').replaceAll('’', "'");
      if (!w) continue; // bare punctuation neither shouts nor interrupts
      if (!SHOUTED.test(w)) {
        if (shouted()) return true;
        plain = soft = hard = sql = 0;
      } else if (CAPS_SQL.has(w)) sql++;
      else if (CAPS_HARD.has(w)) hard++;
      else if (w.length - (w.includes("'") ? 1 : 0) < 3) continue; // "I", "IS", "DO" keep the run going
      else if (CAPS_SOFT.has(w)) soft++;
      else plain++;
    }
    if (shouted()) return true;
  }
  return false;
}

// In a long prompt the middle is pasted material (logs, documents): the person speaks at the start
// and at the end, so the word detectors below only read those two edges.
const EDGE_CHARS = 1000;
const edges = (s) => (s.length <= 2 * EDGE_CHARS ? s : `${s.slice(0, EDGE_CHARS)}\n${s.slice(-EDGE_CHARS)}`);

/** Accumulates the reflex counters one prompt at a time: counts only. */
function reflexCounter() {
  const commands = new Map();
  let short = 0;
  let apologies = 0;
  let rollbacks = 0;
  let retries = 0;
  let yells = 0;
  let panic = 0;
  return {
    /** @param {string} t prompt text  @param {string} f flat(t) */
    add(t, f) {
      const cmd = shortCommand(t);
      if (cmd) bump(commands, cmd);
      if (!t.startsWith('/') && SHORT_PROMPT.test(t)) short++;
      let g = edges(f);
      if (g.includes('’')) g = g.replaceAll('’', "'");
      if (APOLOGY.test(g)) apologies++;
      if (ROLLBACK.test(g)) rollbacks++;
      if (RETRY_LOOP.test(g)) retries++;
      if (isYelling(t)) yells++;
      if (PANIC.test(t) && PANIC.test(edges(stripCode(t)))) panic++;
    },
    /** @param {number[]} sortedLens prompt lengths in characters, ascending */
    result(sortedLens) {
      const n = sortedLens.length;
      const ranked = [...commands.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([phrase, c]) => ({ phrase, count: c }));
      const commandPrompts = ranked.reduce((a, c) => a + c.count, 0);
      return {
        prompts_scanned: n,
        top_command: ranked[0] ?? null,
        top_commands: ranked.slice(0, 5),
        command_prompts: commandPrompts,
        command_prompts_pct: pct(commandPrompts, n, 1),
        median_chars: n ? sortedLens[Math.floor(n / 2)] : 0,
        p95_chars: n ? sortedLens[Math.min(n - 1, Math.ceil(0.95 * n) - 1)] : 0,
        max_chars: n ? sortedLens[n - 1] : 0,
        short_prompts_count: short,
        short_prompts_pct: pct(short, n, 1),
        apologies_count: apologies,
        rollback_count: rollbacks,
        all_caps_yells: yells,
        panic_punctuation: panic,
        retry_loop_count: retries,
        definitions: {
          top_commands: 'prompts whose whole text is one of a fixed list of generic commands (yes, continue, fix, commit, ...); variants are folded',
          short_prompts: 'three words or fewer, slash commands excluded',
          apologies: 'prompts containing sorry / my bad / apologies (and ES, PT, FR, DE forms)',
          rollback: 'prompts containing undo / revert / rollback / git reset / restore / go back to / you broke',
          all_caps_yells: 'prompts with 3+ consecutive upper-case words of 3+ letters, outside code; acronyms and SQL keywords do not count',
          panic_punctuation: 'prompts containing ??? or !!!, outside code',
          retry_loop: "prompts containing still / wrong / again / didn't work / doesn't work / not working",
        },
        scope: `prompts over ${2 * EDGE_CHARS} characters: only the first and last ${EDGE_CHARS} are read for apologies, rollbacks, retries and ???/!!! (the middle is pasted material) and they are never an ALL-CAPS yell`,
        privacy: 'counts only; commands come from a fixed list, never from prompt text',
      };
    },
  };
}

/** Reflex counters for a list of prompts ({text}). */
export function promptReflexes(prompts) {
  const rc = reflexCounter();
  const lens = [];
  for (const p of prompts) {
    const t = p.text.trim();
    lens.push(codePoints(t));
    rc.add(t, flat(t));
  }
  return rc.result(lens.sort((a, b) => a - b));
}

/** Counts over ALL deduplicated human prompts (volume, length, hours). */
export function promptStats(uniq, rawBySource) {
  const n = uniq.length;
  const contains = Object.fromEntries(Object.keys(V1_WORDS).map((k) => [k, 0]));
  const occurrences = { ...contains };
  const hours = new Array(24).fill(0);
  const wd = new Array(7).fill(0);
  const byDay = new Map();
  const bySource = {};
  const lens = [];
  let slash = 0;
  let caps = 0;
  let questions = 0;
  const reflexes = reflexCounter();
  for (const p of uniq) {
    hours[localHour(p.ts)]++;
    wd[localWeekday(p.ts)]++;
    bump(byDay, localDay(p.ts));
    const src = p.src === 'codex_history' ? 'codex_cli' : p.src;
    bySource[src] = (bySource[src] ?? 0) + 1;
    const t = p.text;
    if (t.startsWith('/')) slash++;
    lens.push(codePoints(t));
    if (isShouting(t)) caps++;
    if (t.includes('?')) questions++;
    const f = flatOf(p);
    reflexes.add(t, f);
    if (!ANY_V1.test(f)) continue;
    for (const [k, re] of Object.entries(V1_WORDS)) {
      const c = count(re, f);
      if (c) {
        contains[k]++;
        occurrences[k] += c;
      }
    }
  }
  const sorted = [...lens].sort((a, b) => a - b);
  const totalChars = lens.reduce((a, b) => a + b, 0);
  let peak = 0;
  for (let h = 1; h < 24; h++) if (hours[h] > hours[peak]) peak = h;
  const night = hours.slice(0, 5).reduce((a, b) => a + b, 0);
  const late = hours.slice(22).reduce((a, b) => a + b, 0) + hours.slice(0, 6).reduce((a, b) => a + b, 0);
  let busiest = null;
  for (const [day, c] of byDay) if (!busiest || c > busiest.prompts) busiest = { date: day, prompts: c };
  const rawTotal = Object.values(rawBySource ?? {}).reduce((a, b) => a + b, 0);
  return {
    stats: {
      total_human_prompts: n,
      by_source: bySource,
      duplicates_removed: rawTotal ? rawTotal - n : 0,
      prompts_containing: contains,
      word_occurrences: occurrences,
      please_rate_pct: pct(contains.please, n),
      swear_rate_pct: pct(contains.swears, n),
      thanks_per_swear: Math.round((contains.thanks / Math.max(contains.swears, 1)) * 100) / 100,
      question_prompts: questions,
      slash_command_prompts: slash,
      all_caps_prompts: caps,
      avg_prompt_chars: n ? Math.round((totalChars / n) * 10) / 10 : 0,
      median_prompt_chars: n ? sorted[Math.floor(n / 2)] : 0,
      longest_prompt_chars: n ? sorted[n - 1] : 0,
      total_prompt_chars: totalChars,
      prompts_over_1000_chars: lens.filter((x) => x > 1000).length,
      hourly_local: hours,
      peak_hour_local: peak,
      peak_hour_prompts: hours[peak],
      weekday_local: Object.fromEntries(WEEKDAYS.map((d, i) => [d, wd[i]])),
      weekend_pct: pct(wd[5] + wd[6], n, 1),
      night_owl_pct_00_05: pct(night, n),
      night_owl_prompts: night,
      after_22_or_before_6_pct: pct(late, n, 1),
      busiest_prompt_day: busiest,
      privacy: 'aggregate counts only; no prompt text is stored in this file',
    },
    byDay,
    reflexes: reflexes.result(sorted),
  };
}

// ----------------------------------------------------------------------------- the audit
/**
 * Multilingual word audit over deduplicated prompts (meta-prompts already removed).
 * Case-insensitive, word-boundary, accent-insensitive (ñ preserved). Returns aggregate counts only.
 */
export function promptAudit(prompts) {
  const n = prompts.length;
  const lang = new Map();
  const langSrc = { cli: {}, t3: {} };
  const occ = new Map();
  const hit = new Map();
  const grp = new Map();
  const domain = { science: { prompts: 0, occurrences: 0 }, saas: { prompts: 0, occurrences: 0 } };
  const add = (kind, key, k, flags) => {
    if (!k) return;
    bump(occ, `${kind}|${key}`, k);
    bump(hit, `${kind}|${key}`);
    flags?.add(key);
  };

  for (const p of prompts) {
    const t = p.text;
    const label = detectLanguage(t);
    bump(lang, label);
    const surface = p.src.startsWith('t3_') ? 't3' : 'cli';
    const short = label.split(':')[0];
    langSrc[surface][short] = (langSrc[surface][short] ?? 0) + 1;
    const esCtx = label === 'es' || label === 'mixed';
    const low = t.normalize('NFC').toLowerCase();
    const f = flatOf(p);

    const sw = new Set();
    for (const [key, k] of swearKeys(t, f, { es: esCtx, de: label === 'other:de' })) add('swear', key, k, sw);
    const pol = new Set();
    if (ANY_POLITE.test(f)) for (const [key, , re] of POLITE_TERMS) add('polite', key, count(re, f), pol);
    const fr = new Set();
    // "aún" keeps its accent in `low` only, so it is checked apart from the accent-stripped prescreen
    const maybeFrustrated = ANY_FRUSTRATION.test(f);
    for (const [key, , re, mode] of FRUSTRATION_TERMS) {
      if (mode === true && !esCtx) continue;
      let k;
      if (mode === 'aun') k = (maybeFrustrated ? count(re, f) : 0) + (low.includes('aún') ? count(AUN_ACC, low) : 0);
      else if (!maybeFrustrated) continue;
      else if (mode === 'por_que') k = esCtx ? count(re, f) : count(POR_QUE_ACC, low); // unaccented only in Spanish prompts
      else k = count(re, f);
      add('frustration', key, k, fr);
    }
    if (NO_LEAD.test(f)) add('frustration', 'no (leading)', 1, fr);
    const kNo = count(NO_ANY, f);
    if (kNo) add('ref', 'no (anywhere)', kNo);

    if (sw.size) {
      bump(grp, 'swear_any');
      for (const lg of new Set([...sw].map((k) => SWEAR_BY_KEY.get(k).lg))) bump(grp, `swear_${lg}`);
      if ([...sw].some((k) => SWEAR_BY_KEY.get(k).tier === 'strong')) bump(grp, 'swear_strong_any');
    }
    const any = (set, keys) => keys.some((k) => set.has(k));
    if (any(pol, ['please', 'por favor'])) bump(grp, 'please_any');
    if (any(pol, ['thanks', 'gracias'])) bump(grp, 'thanks_any');
    if (any(pol, CORE_POLITE)) bump(grp, 'polite_core_any');
    if (pol.size) bump(grp, 'polite_any');
    if (any(fr, CORE_FRUSTRATION)) bump(grp, 'frustration_core_any');
    if (any(fr, ['why', 'por qué'])) bump(grp, 'why_any');
    if (any(fr, ['fix', 'arregla'])) bump(grp, 'fix_any');
    if (any(fr, ['still', 'todavía/aún'])) bump(grp, 'still_any');
    if (fr.size) bump(grp, 'frustration_any');
    if (any(fr, STEERING)) bump(grp, 'steering_any');

    for (const d of ['science', 'saas']) {
      const k = count(DOMAIN[d], f);
      if (k) {
        domain[d].prompts++;
        domain[d].occurrences += k;
      }
    }
  }

  const g = (k) => grp.get(k) ?? 0;
  const cell = (kind, key) => ({ occurrences: occ.get(`${kind}|${key}`) ?? 0, prompts: hit.get(`${kind}|${key}`) ?? 0 });

  // ---- language mix
  const other = {};
  for (const [k, v] of lang) if (k.startsWith('other:')) other[k.slice(6)] = v;
  const otherTotal = Object.values(other).reduce((a, b) => a + b, 0);
  const L = (k) => lang.get(k) ?? 0;
  const classified = L('en') + L('es') + L('mixed') + otherTotal;
  const cp = (x) => pct(x, Math.max(classified, 1), 1);
  const language = {
    english: L('en'),
    spanish: L('es'),
    mixed_en_es: L('mixed'),
    other,
    slash_commands: L('command'),
    no_language_signal: L('no_signal'),
    classified_prompts: classified,
    pct_of_classified: { english: cp(L('en')), spanish: cp(L('es')), mixed_en_es: cp(L('mixed')), other: cp(otherTotal) },
    prompts_with_any_spanish: L('es') + L('mixed'),
    by_surface: langSrc,
    method:
      'Stopword heuristic after removing code, URLs, paths and identifier-like tokens. Spanish needs at least one strong ' +
      'marker; ambiguous short words and accents only count once a strong marker is present. mixed = both languages with ' +
      '>=2 hits and the smaller side >=35% of the larger. no_language_signal = no stopword at all. Slash commands are apart.',
  };

  // ---- swears
  const byLang = {};
  for (const [key, { lg, tier }] of SWEAR_BY_KEY) {
    const e = (byLang[lg] ??= {
      total_occurrences: 0,
      strong_occurrences: 0,
      mild_occurrences: 0,
      prompts: g(`swear_${lg}`),
      detected: {},
      checked_zero: [],
    });
    const c = cell('swear', key);
    if (c.occurrences) {
      e.detected[key] = { ...c, tier };
      e.total_occurrences += c.occurrences;
      e[`${tier}_occurrences`] += c.occurrences;
    } else {
      e.checked_zero.push(key);
    }
  }
  for (const e of Object.values(byLang)) {
    e.detected = Object.fromEntries(Object.entries(e.detected).sort((a, b) => b[1].occurrences - a[1].occurrences));
  }
  const swTotal = Object.values(byLang).reduce((a, e) => a + e.total_occurrences, 0);
  const swStrong = Object.values(byLang).reduce((a, e) => a + e.strong_occurrences, 0);
  // the jar, ready to draw: languages ranked by count, each with its words ranked by count
  const jarByLang = SWEAR_LANGS.filter((lg) => byLang[lg].total_occurrences)
    .map((lg) => ({
      lang: lg,
      count: byLang[lg].total_occurrences,
      prompts: byLang[lg].prompts,
      words: Object.entries(byLang[lg].detected).map(([word, c]) => ({ word, count: c.occurrences })),
    }))
    .sort((a, b) => b.count - a.count);
  let topWord = null; // most used word of any tier
  let topStrong = null; // most used profanity (insults such as "useless" left out)
  for (const e of jarByLang) {
    for (const w of e.words) {
      const entry = { word: w.word, lang: e.lang, count: w.count };
      if (!topWord || w.count > topWord.count) topWord = entry;
      if (SWEAR_BY_KEY.get(w.word).tier === 'strong' && (!topStrong || w.count > topStrong.count)) topStrong = entry;
    }
  }

  const polite = Object.fromEntries(POLITE_TERMS.map(([key, lg]) => [key, { ...cell('polite', key), language: lg }]));
  const frus = Object.fromEntries(FRUSTRATION_TERMS.map(([key, lg]) => [key, { ...cell('frustration', key), language: lg }]));
  frus['no (leading)'] = { ...cell('frustration', 'no (leading)'), language: 'en+es' };

  const corePolOcc = CORE_POLITE.reduce((a, k) => a + polite[k].occurrences, 0);
  const coreFrOcc = CORE_FRUSTRATION.reduce((a, k) => a + frus[k].occurrences, 0);
  const r1 = (x) => Math.round(x * 10) / 10;
  const ratios = {
    prompts_per_please: r1(n / Math.max(g('please_any'), 1)),
    please_rate_pct: pct(g('please_any'), n),
    prompts_per_thanks: r1(n / Math.max(g('thanks_any'), 1)),
    prompts_per_swear: r1(n / Math.max(g('swear_any'), 1)),
    swear_rate_pct: pct(g('swear_any'), n),
    polite_prompts: g('polite_core_any'),
    frustration_prompts: g('frustration_core_any'),
    frustration_to_politeness_by_prompts: r1(g('frustration_core_any') / Math.max(g('polite_core_any'), 1)),
    polite_word_occurrences: corePolOcc,
    frustration_word_occurrences: coreFrOcc,
    frustration_to_politeness_by_occurrences: r1(coreFrOcc / Math.max(corePolOcc, 1)),
    steering_prompts: g('steering_any'),
    steering_rate_pct: pct(g('steering_any'), n),
    definition:
      'polite = please/pls/plz + por favor + thanks/thx + gracias; frustration = why/por qué + fix/arregla + still/todavía/aún; ' +
      'steering = actually/en realidad + wait/espera + stop/para + prompts opening with "no"',
  };

  const langsSwearing = Object.entries(byLang).filter(([, e]) => e.total_occurrences).length;
  const rate = n ? (100 * g('swear_any')) / n : 0;
  let status;
  if (swTotal === 0) status = 'SPOTLESS';
  else if (rate < 0.5) status = langsSwearing < 2 ? 'SURPRISINGLY CIVIL' : 'BILINGUAL, BARELY';
  else if (rate < 2) status = langsSwearing < 2 ? 'OCCASIONAL OFFENDER' : 'BILINGUAL OFFENDER';
  else status = langsSwearing < 2 ? 'MENACE' : 'BILINGUAL MENACE';

  return {
    prompts_audited: n,
    language,
    swears: {
      total_occurrences: swTotal,
      strong_occurrences: swStrong,
      mild_occurrences: swTotal - swStrong,
      prompts_with_any: g('swear_any'),
      prompts_with_swears: g('swear_any'),
      prompts_with_strong: g('swear_strong_any'),
      swear_rate_pct: pct(g('swear_any'), n),
      one_every_n_prompts: g('swear_any') ? Math.max(1, Math.round(n / g('swear_any'))) : null,
      top_word: topWord,
      top_strong_word: topStrong,
      by_lang: jarByLang,
      total_by_language: Object.fromEntries(Object.entries(byLang).map(([lg, e]) => [lg, e.total_occurrences])),
      by_language: byLang,
      languages_checked: SWEAR_LANGS,
      words_checked: SWEAR_BY_KEY.size,
      note:
        'Fixed word list; only its keys are ever written. tier strong = profanity, mild = insults / minced oaths. ' +
        'Code blocks, inline code and URLs are skipped. Ambiguous forms (unaccented Spanish, German "mist") only count inside a prompt of that language.',
    },
    politeness: {
      words: polite,
      prompts_with_please: g('please_any'),
      prompts_with_thanks: g('thanks_any'),
      prompts_with_please_or_thanks: g('polite_core_any'),
      prompts_with_any_polite_word: g('polite_any'),
    },
    frustration: {
      words: frus,
      prompts_with_why: g('why_any'),
      prompts_with_fix: g('fix_any'),
      prompts_with_still: g('still_any'),
      prompts_with_why_fix_or_still: g('frustration_core_any'),
      prompts_with_any_frustration_word: g('frustration_any'),
      no_anywhere: cell('ref', 'no (anywhere)'),
    },
    domain_signals: {
      science_systems: domain.science,
      saas_product: domain.saas,
      note: 'prompts containing at least one word of a fixed vocabulary per category; counts only',
    },
    ratios,
    verdict: {
      status,
      rule: 'share of prompts containing any listed swear: 0 = SPOTLESS, <0.5% = CIVIL, <2% = OFFENDER, else MENACE; BILINGUAL when two or more languages have hits',
    },
    counting: "'occurrences' = every match; 'prompts' = prompts containing at least one match. Whole prompt text is scanned in memory.",
    privacy: 'aggregate counts only; no prompt text is stored in this file',
  };
}
