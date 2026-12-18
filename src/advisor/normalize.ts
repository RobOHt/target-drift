/**
 * Ask, step 1: turn a typed question into a predictable token stream.
 *
 * In order:
 *  1. Clean the raw text: Unicode quotes and dashes, "U.S." -> USA, every way of writing GLP-1 -> "glp1",
 *     "HCP-7F3A2C" -> "HCP 7F3A2C", "2020-2024" -> "2020 to 2024", "FY24" and "'24" -> 2024,
 *     "1,204" -> 1204, "10%" -> "10 percent".
 *  2. Split into word tokens. Each token keeps the word as typed, because case matters later
 *     (a bare "IN" is Indiana only when written in capitals; "in" is a preposition).
 *  3. Expand contractions ("what's" -> "what is", "didn't" -> "did not") and drop possessives ("Ohio's" -> "ohio").
 *  4. Fix common typos from a fixed table, then fuzzy-correct the long names we know (products, molecules,
 *     long state names, a few domain words) by Damerau-Levenshtein distance: 1 edit for names of 6 to 8
 *     letters, 2 for 9 or more, and only when exactly one name is that close. Words the router knows are
 *     never changed, so "missing" can never become "Missouri".
 *
 * Everything here is a pure function of the input string, so a question always normalizes the same way.
 */

export interface Token {
  /** normalized form used for matching: lower case, contractions expanded, typos fixed */
  t: string;
  /** the word as typed, case preserved (tokens split from one word share it) */
  raw: string;
}

export interface Normalized {
  original: string;
  tokens: Token[];
  /** tokens joined by single spaces */
  text: string;
  /** corrections applied, shown in the routing trace */
  fixes: { from: string; to: string }[];
  /** true when the question is typed mostly in capitals, so capitals carry no signal */
  shouting: boolean;
}

/** Raw text rewrites, applied in order before tokenizing. */
const RAW_REWRITES: [RegExp, string][] = [
  [/[‘’ʼ`´]/g, "'"],
  [/[“”]/g, '"'],
  [/[‐-―−]/g, '-'],
  // "U.S." and "U.S.A." before the dots are lost; written as USA so it is never read as the pronoun "us".
  [/\b[uU]\.\s?[sS]\.(?:\s?[aA]\.)?/g, ' USA '],
  // GLP-1, GLP 1, GLP1, GLP-1s, GLP-1 RA(s) -> glp1
  [/\bglp\s*-?\s*1(?:\s*-?\s*ras?\b)?s?\b/gi, ' glp1 '],
  // pid prefixes: "HCP-7F3A2C", "HCP #7F3A2C", "pid: 7f3a2c", "HCP7F3A2C"
  [/\b(hcp|pid)\s*(?:#|:|-|no\.?|number)?\s*([0-9a-z]{6})\b/gi, '$1 $2'],
  [/\bhcp([0-9a-z]{6})\b/gi, 'hcp $1'],
  // year ranges
  [/\b((?:19|20)\d\d)\s*(?:-|\/)\s*((?:19|20)\d\d)\b/g, '$1 to $2'],
  [/\b((?:19|20)\d\d)\s*-\s*(\d\d)\b/g, '$1 to 20$2'],
  // FY24, CY2024, '24
  [/\b(?:fy|cy)\s*'?(\d\d)\b/gi, '20$1'],
  [/\b(?:fy|cy)\s*((?:19|20)\d\d)\b/gi, '$1'],
  [/(^|[\s(])'(\d\d)\b/g, '$120$2'],
  // thousands separators and percent signs
  [/(\d),(?=\d{3}\b)/g, '$1'],
  [/(\d)\s*%/g, '$1 percent'],
  [/&/g, ' and '],
  [/(\w)\s*\+/g, '$1 plus '],
];

/** A token is a number (with optional decimals) or a word, with an optional apostrophe suffix. */
const TOKEN_RE = /\d+(?:\.\d+)?(?![A-Za-z0-9])|[A-Za-z0-9]+(?:'[A-Za-z]+)?'?/g;

const CONTRACTIONS: Record<string, string> = {
  "what's": 'what is', "who's": 'who is', "where's": 'where is', "how's": 'how is', "it's": 'it is',
  "that's": 'that is', "there's": 'there is', "here's": 'here is', "let's": 'let us', "which's": 'which is',
  "isn't": 'is not', "aren't": 'are not', "wasn't": 'was not', "weren't": 'were not', "don't": 'do not',
  "doesn't": 'does not', "didn't": 'did not', "haven't": 'have not', "hasn't": 'has not', "hadn't": 'had not',
  "won't": 'will not', "wouldn't": 'would not', "can't": 'can not', "couldn't": 'could not',
  "shouldn't": 'should not', "we're": 'we are', "they're": 'they are', "you're": 'you are', "i'm": 'i am',
  "we've": 'we have', "they've": 'they have', "i've": 'i have', "we'll": 'we will', "i'd": 'i would',
  "we'd": 'we would', "where'd": 'where did', "how'd": 'how did', "who'd": 'who did', "what'd": 'what did',
};

/**
 * Typos and spelling variants seen in pharma questions, one token to one or more tokens.
 * Product and state misspellings that the fuzzy step would also catch are listed when they are
 * two edits away (for example "manjaro") or common enough to deserve an exact entry.
 */
const TYPOS: Record<string, string> = {
  // products and molecules
  manjaro: 'mounjaro', monjaro: 'mounjaro', mounjero: 'mounjaro', moundjaro: 'mounjaro', mounjarro: 'mounjaro',
  munjaro: 'mounjaro', mounjaros: 'mounjaro', trulicty: 'trulicity', trulisity: 'trulicity', trulicy: 'trulicity',
  truliciti: 'trulicity', trulicities: 'trulicity', ozempik: 'ozempic', ozempics: 'ozempic', ozempi: 'ozempic',
  ozmpic: 'ozempic', ozepmic: 'ozempic', rybelus: 'rybelsus', rybelsis: 'rybelsus', ribelsus: 'rybelsus',
  victosa: 'victoza', viktoza: 'victoza', wegovey: 'wegovy', wegovi: 'wegovy', zepbond: 'zepbound',
  zepboud: 'zepbound', saxsenda: 'saxenda', bydurion: 'bydureon', byeta: 'byetta', xultofy: 'xultophy',
  semaglutid: 'semaglutide', semeglutide: 'semaglutide', tirzepatid: 'tirzepatide', terzepatide: 'tirzepatide',
  dulaglutid: 'dulaglutide', glp: 'glp1', glp1s: 'glp1', glp1ra: 'glp1', glp1ras: 'glp1',
  // domain words
  perscribers: 'prescribers', presribers: 'prescribers', prescibers: 'prescribers', precribers: 'prescribers',
  prescribors: 'prescribers', perscriber: 'prescriber', presriber: 'prescriber', prescibing: 'prescribing',
  perscribing: 'prescribing', presribing: 'prescribing', prescriptors: 'prescribers', hpc: 'hcp', hpcs: 'hcps',
  docs: 'doctors', docters: 'doctors', doctros: 'doctors', shere: 'share', sahre: 'share',
  shar: 'share', shares: 'share', loosing: 'losing', lossing: 'losing', loose: 'lose', looses: 'loses',
  lossed: 'lost', gainning: 'gaining', gaing: 'gaining', competiter: 'competitor', competetor: 'competitor',
  competitior: 'competitor', competiters: 'competitors', competetors: 'competitors', compititors: 'competitors',
  concentraded: 'concentrated', consentrated: 'concentrated', concetrated: 'concentrated',
  concentraion: 'concentration', concentation: 'concentration', stail: 'stale', stael: 'stale', targt: 'target',
  taget: 'target', tagret: 'target', lsit: 'list', waht: 'what', whta: 'what', hwo: 'how', whihc: 'which',
  wich: 'which', whcih: 'which', teh: 'the', staets: 'states', sates: 'states', slpped: 'slipped',
  sliped: 'slipped', sliping: 'slipping', missin: 'missing', mising: 'missing', explian: 'explain',
  expain: 'explain', scroe: 'score', socre: 'score', wieght: 'weight', weigth: 'weight', wieghts: 'weights',
  weigths: 'weights', weigh: 'weight', heavyly: 'heavily', heavly: 'heavily', writters: 'writers',
  writter: 'writer', wrters: 'writers', endocrinoligists: 'endocrinologists', endocrinologits: 'endocrinologists',
  // US state spellings that are two edits away from the name
  pensylvania: 'pennsylvania', pensilvania: 'pennsylvania', massachussets: 'massachusetts',
  massachussetts: 'massachusetts', conneticut: 'connecticut', connecticutt: 'connecticut',
  missisippi: 'mississippi', mississipi: 'mississippi', tennesee: 'tennessee', tenessee: 'tennessee',
  louisianna: 'louisiana', arizonia: 'arizona', cali: 'california', calif: 'california', fla: 'florida',
};

/** Two-token spellings that mean one word. */
const JOINS: [string, string, string][] = [
  ['re', 'weight', 'reweight'],
  ['re', 'weighted', 'reweighted'],
  ['re', 'weighting', 'reweighting'],
  ['de', 'emphasize', 'deemphasize'],
  ['de', 'emphasise', 'deemphasize'],
  ['down', 'weight', 'downweight'],
  ['up', 'weight', 'upweight'],
  ['zep', 'bound', 'zepbound'],
  ['d', 'c', 'dc'],
  ['n', 'p', 'np'],
  ['p', 'a', 'pa'],
];

/**
 * Long names worth fuzzy-correcting. Short words are not on the list on purpose: one edit turns many short
 * English words into each other.
 */
export const FUZZY_TARGETS: readonly string[] = [
  'ozempic', 'mounjaro', 'trulicity', 'rybelsus', 'victoza', 'liraglutide', 'bydureon', 'byetta', 'soliqua',
  'xultophy', 'adlyxin', 'wegovy', 'zepbound', 'saxenda', 'semaglutide', 'tirzepatide', 'dulaglutide',
  'exenatide', 'lixisenatide',
  'pennsylvania', 'massachusetts', 'connecticut', 'mississippi', 'tennessee', 'louisiana', 'california',
  'minnesota', 'wisconsin', 'kentucky', 'colorado', 'oklahoma', 'nebraska', 'illinois', 'michigan', 'maryland',
  'virginia', 'delaware', 'arkansas', 'missouri', 'carolina', 'hampshire', 'washington', 'alabama', 'georgia',
  'indiana', 'arizona', 'florida', 'montana', 'wyoming', 'vermont', 'oregon', 'nevada', 'alaska', 'hawaii',
  'kansas', 'dakota', 'jersey', 'mexico', 'columbia',
  'prescribers', 'prescriber', 'prescribing', 'concentrated', 'concentration', 'competitors', 'competitor',
  'endocrinologists', 'endocrinologist', 'endocrinology', 'practitioners', 'practitioner', 'cardiologists',
  'cardiology',
];

/** Words that look like a fuzzy target but are ordinary words; never corrected. */
const NEVER_FUZZ = new Set([
  'indian', 'agenda', 'victor', 'victory', 'olympic', 'georgian', 'virgin', 'colored', 'missing', 'mission',
  'misses', 'competing', 'competition', 'prescribed', 'prescribe', 'prescription', 'prescriptions',
  'description', 'subscribers', 'concentrate', 'carolinas', 'kansans', 'texans', 'dakotas', 'colombia',
]);

/** Damerau-Levenshtein distance (optimal string alignment), with an early exit above `max`. */
export function editDistance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = 0; i < rows; i++) d[i]![0] = i;
  for (let j = 0; j < cols; j++) d[0]![j] = j;
  for (let i = 1; i < rows; i++) {
    let rowMin = Infinity;
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length]![b.length]!;
}

function allowedEdits(target: string): number {
  if (target.length >= 9) return 2;
  if (target.length >= 6) return 1;
  return 0;
}

/** The single fuzzy target within reach of `word`, or null when none or several are equally close. */
export function fuzzyMatch(word: string, targets: readonly string[] = FUZZY_TARGETS): string | null {
  if (word.length < 5 || !/^[a-z]+$/.test(word) || NEVER_FUZZ.has(word)) return null;
  let best: string | null = null;
  let bestD = Infinity;
  let tie = false;
  for (const target of targets) {
    if (target === word) return null;
    const max = allowedEdits(target);
    if (max === 0) continue;
    const dist = editDistance(word, target, max);
    if (dist > max) continue;
    if (dist < bestD) {
      best = target;
      bestD = dist;
      tie = false;
    } else if (dist === bestD && target !== best) {
      tie = true;
    }
  }
  return tie ? null : best;
}

function isShouting(text: string): boolean {
  const letters = text.replace(/[^A-Za-z]/g, '');
  if (letters.length < 8) return false;
  const upper = letters.replace(/[^A-Z]/g, '').length;
  return upper / letters.length > 0.6;
}

/**
 * Normalize a question. `known` holds words that must never be fuzzy-corrected (the router passes
 * its whole vocabulary), so only genuinely unknown words can be read as a near-miss product or state.
 */
export function normalize(question: string, known: ReadonlySet<string> = new Set()): Normalized {
  const original = question;
  let s = question.normalize('NFKC');
  for (const [re, rep] of RAW_REWRITES) s = s.replace(re, rep);

  const fixes: { from: string; to: string }[] = [];
  let tokens: Token[] = [];
  for (const m of s.matchAll(TOKEN_RE)) {
    const raw = m[0];
    let lower = raw.toLowerCase();
    const expanded = CONTRACTIONS[lower];
    if (expanded) {
      for (const t of expanded.split(' ')) tokens.push({ t, raw });
      continue;
    }
    if (lower.endsWith("'s")) lower = lower.slice(0, -2);
    lower = lower.replace(/'/g, '');
    if (lower) tokens.push({ t: lower, raw });
  }

  // join split words ("re weight" -> "reweight")
  const joined: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i]!;
    const b = tokens[i + 1];
    const join = b ? JOINS.find(([x, y]) => x === a.t && y === b.t) : undefined;
    if (join && b) {
      joined.push({ t: join[2], raw: `${a.raw} ${b.raw}` });
      i++;
    } else {
      joined.push(a);
    }
  }
  tokens = joined;

  // typo table, then fuzzy names
  for (const tok of tokens) {
    const fixed = TYPOS[tok.t];
    if (fixed && fixed !== tok.t) {
      fixes.push({ from: tok.t, to: fixed });
      tok.t = fixed;
      continue;
    }
    if (known.has(tok.t)) continue;
    const near = fuzzyMatch(tok.t);
    if (near) {
      fixes.push({ from: tok.t, to: near });
      tok.t = near;
    }
  }

  return {
    original,
    tokens,
    text: tokens.map((t) => t.t).join(' '),
    fixes,
    shouting: isShouting(original),
  };
}
