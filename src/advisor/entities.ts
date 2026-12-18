/**
 * Ask, step 2: find the things a question is about. Pure functions of the normalized tokens and meta.json.
 *
 * Entities: products (with a role, brand or competitor), "our brand" words, national scope, US states
 * (by name, and by two letter code under guards), Census regions, years (absolute and relative, each with a
 * role), periods finer than a year ("this quarter"), specialties, a pid, score factors, a what-if direction
 * and a decile cut. Each entity keeps the words it came from, so the routing trace can show them.
 *
 * Matching is longest phrase first and left to right, and a token belongs to at most one entity, so
 * "West Virginia" is a state and never the West region, and "insulin degludec/liraglutide" is Xultophy,
 * not Victoza.
 */
import type { DataMeta, FactorKey } from '../engine/types';
import { normalize, type Normalized, type Token } from './normalize';

export type ProductRole = 'brand' | 'competitor';
export type YearRole = 'plain' | 'since' | 'until' | 'list';
export type Period = 'day' | 'week' | 'month' | 'quarter';

export interface YearMention {
  value: number;
  /** since: start of a range; until: end of a range; list: the year a target list was built on */
  role: YearRole;
  term: string;
  at: number;
  /** true for "this year", "last year", "2 years ago" */
  relative: boolean;
}

export interface Entities {
  products: { id: number; role: ProductRole; term: string; at: number; end: number }[];
  /** "our brand", "we", "us", "my brand": the brand picked in the top bar */
  ourBrand: boolean;
  /** "national", "nationwide", "US", "across the country", "all states" */
  national: boolean;
  states: { code: string; term: string; at: number }[];
  regions: { name: string; term: string; at: number }[];
  years: YearMention[];
  /** explicit years after the latest data year */
  futureYears: number[];
  /** "next year", "next quarter" */
  futureWords: string[];
  /** token index of the first future year or future word, so refusal rules can compare positions */
  futureAt: number | null;
  /** explicit years before the first data year */
  earlyYears: number[];
  /** a period finer than a year ("this quarter"): answered with the selected year's annual data and a note */
  period: Period | null;
  specialties: { group: string; term: string; at: number }[];
  pid: { value: string; term: string; at: number } | null;
  /** score factors named; `note` explains a loose reading such as "potential" */
  factors: { key: FactorKey; term: string; at: number; note?: string }[];
  /** what-if direction: more weight or less */
  direction: 'up' | 'down' | null;
  minDecile: { value: number; term: string } | null;
  /** interpretation notes shown with the answer */
  notes: string[];
  /** tokens with entity spans replaced by <product>, <state>, <region>, <year>, <pid>, <specialty> */
  masked: string[];
  /** for each masked token, the index of its first normalized token */
  maskedAt: number[];
}

// ---------- lexicon ----------

interface Phrase<V> {
  words: string[];
  value: V;
}

export interface Lexicon {
  meta: DataMeta;
  firstYear: number;
  latestYear: number;
  products: Phrase<{ id: number; note?: string }>[];
  stateNames: Phrase<string>[];
  /** lower case two letter code -> code */
  stateCodes: Map<string, string>;
  regions: Phrase<string>[];
  specialties: Phrase<string>[];
  factors: Phrase<{ key: FactorKey; note?: string }>[];
  /** every word the lexicon knows; never fuzzy-corrected */
  words: Set<string>;
  productName: (id: number) => string;
  stateName: (code: string) => string;
  /** state codes of a Census region */
  regionStates: (region: string) => string[];
}

/** Extra phrases per product, beyond the names and brand strings in meta.json. */
const PRODUCT_ALIASES: Record<string, string[]> = {
  Rybelsus: ['oral semaglutide', 'semaglutide tablets', 'semaglutide tablet'],
  Victoza: ['victoza 2 pak', 'victoza 3 pak'],
  'Liraglutide (generic)': ['generic liraglutide', 'liraglutide generic', 'generic victoza'],
  Bydureon: ['bydureon bcise', 'bcise', 'bydureon pen', 'exenatide er', 'exenatide extended release', 'exenatide microspheres', 'weekly exenatide'],
  Soliqua: ['soliqua 100 33', 'insulin glargine lixisenatide', 'glargine lixisenatide', 'insulin glargine and lixisenatide'],
  Xultophy: ['xultophy 100 3.6', 'insulin degludec liraglutide', 'degludec liraglutide', 'insulin degludec and liraglutide'],
  Adlyxin: ['lyxumia'],
};

/** Molecules map to one product by default, with a visible note when the molecule has several. */
const MOLECULE_DEFAULTS: { phrase: string; product: string; note?: string }[] = [
  { phrase: 'semaglutide', product: 'Ozempic', note: 'Semaglutide is sold as Ozempic, Rybelsus and Wegovy; this uses Ozempic. Name Rybelsus or Wegovy to see those.' },
  { phrase: 'tirzepatide', product: 'Mounjaro', note: 'Tirzepatide is sold as Mounjaro and Zepbound; this uses Mounjaro. Name Zepbound to see it.' },
  { phrase: 'dulaglutide', product: 'Trulicity' },
  { phrase: 'liraglutide', product: 'Victoza', note: 'Liraglutide is sold as Victoza, generic liraglutide, Saxenda and in Xultophy; this uses Victoza.' },
  { phrase: 'exenatide', product: 'Byetta', note: 'Exenatide is sold as Byetta and as Bydureon, the weekly form; this uses Byetta.' },
  { phrase: 'lixisenatide', product: 'Adlyxin', note: 'Lixisenatide is sold as Adlyxin and in Soliqua; this uses Adlyxin.' },
];

/** Extra state phrases; names come from meta.json. */
const STATE_ALIASES: Record<string, string[]> = {
  DC: ['dc', 'washington dc', 'the district'],
  NY: ['new york state'],
  WA: ['washington state'],
};
/** meta.json rows that are not places a question names, and codes that are not read as codes */
const NOT_A_PLACE = new Set(['XX', 'ZZ']);
const NO_CODE = new Set(['AE', 'AP', 'XX', 'ZZ']);

/**
 * Two letter state codes. The rule (SPEC 5): a bare code counts only when it is written in capitals, or follows
 * "in". Guards on top of that rule:
 *  - STRICT_CODES are common abbreviations in this domain ("MD" a doctor, "PA" a physician assistant, "ID" an
 *    identifier, "VA" Veterans Affairs): even in capitals they need "in" ("in PA").
 *  - START_WORD_CODES are words at the start of a sentence ("OK, so...", "Hi"): not read there.
 *  - WORD_CODES are English words; after "in" they still need a clean continuation, so "in or out" is not Oregon.
 *  - A sentence typed in capitals carries no case signal, so capitals do not count there.
 */
const STRICT_CODES = new Set(['MD', 'PA', 'ID', 'VA', 'PR', 'VI', 'MP', 'CO', 'MS']);
const START_WORD_CODES = new Set(['OK', 'HI', 'OH', 'ME', 'IN', 'OR', 'DE', 'LA', 'MA', 'AL', 'SO']);
const WORD_CODES = new Set(['in', 'or', 'me', 'ok', 'hi', 'de', 'pa', 'oh', 'co', 'la', 'ma', 'md', 'mo', 'ne', 'al', 'id', 'ms', 'ga', 'wa', 'va']);
const CODE_FOLLOWERS = new Set([
  'and', 'or', 'vs', 'versus', 'compared', 'for', 'since', 'from', 'during', 'last', 'this', 'in', 'at', 'over',
  'between', 'to', 'with', 'by', 'plus', 'year', 'years', 'only', 'alone', 'state', 'too', 'than', 'is', 'are',
  'was', 'were', 'did', 'does', 'do', 'has', 'have', 'right', 'now', 'lately', 'recently', 'specifically',
]);

const REGION_PHRASES: Record<string, string[]> = {
  Northeast: ['northeast', 'north east', 'northeastern', 'new england', 'mid atlantic'],
  Midwest: ['midwest', 'mid west', 'midwestern', 'middle west'],
  South: ['south', 'southern', 'southeast', 'south east', 'southeastern'],
  West: ['west', 'western', 'west coast', 'pacific', 'mountain west'],
};
/** "went south" is a decline, not a region */
const REGION_IDIOM_BEFORE = new Set(['went', 'go', 'gone', 'going', 'goes', 'head', 'heading', 'headed']);
/**
 * Region abbreviations. "NE states", "the NE" and "MW region" are regions: a state code never takes a plural
 * "states" after it. A bare "NE" stays Nebraska ("share in NE"). SE has no state of its own; it is read as the
 * South, the Census region the Southeast belongs to.
 */
const REGION_CODES: Record<string, string> = { ne: 'Northeast', mw: 'Midwest', se: 'South' };
const REGION_NOUNS = new Set(['states', 'state', 'region', 'regions']);

const SPECIALTY_PHRASES: Record<string, string[]> = {
  'Family Practice': ['family practice', 'family medicine', 'family physician', 'family physicians', 'family doctor', 'family doctors', 'family practitioner', 'family practitioners', 'fp', 'fps'],
  'Nurse Practitioner': ['nurse practitioner', 'nurse practitioners', 'np', 'nps', 'nurse prescribers'],
  'Internal Medicine': ['internal medicine', 'internist', 'internists'],
  'Physician Assistant': ['physician assistant', 'physician assistants', 'physician associate', 'physician associates', 'pas'],
  Endocrinology: ['endocrinology', 'endocrinologist', 'endocrinologists', 'endo', 'endos', 'endocrine'],
  'Resident or trainee': ['resident', 'residents', 'trainee', 'trainees'],
  'General Practice': ['general practice', 'general practitioner', 'general practitioners', 'gp', 'gps'],
  Cardiology: ['cardiology', 'cardiologist', 'cardiologists', 'cardio'],
};

/**
 * Score factors (SPEC 3.2) by name and synonym. "Volume" alone is the brand's own volume; "potential" is read
 * as GLP-1 volume, the largest Potential factor, and the answer says so. Each factor's key, typed as one word
 * the way analysts copy it from a weights file ("classGrowth"), names it too.
 */
const FACTOR_PHRASES: { key: FactorKey; phrases: string[]; notes?: Record<string, string> }[] = [
  { key: 'classGrowth', phrases: ['classgrowth', 'glp1 growth', 'class growth', 'market growth', 'category growth', 'glp1 claims growth', 'growth'] },
  {
    key: 'classVolume',
    phrases: ['classvolume', 'glp1 volume', 'class volume', 'market volume', 'category volume', 'total volume', 'glp1 claims', 'total glp1 claims', 'class claims', 'market potential', 'potential'],
    notes: {
      potential: '"Potential" is read as GLP-1 volume, the largest of the three Potential factors.',
      'market potential': '"Market potential" is read as GLP-1 volume, the largest of the three Potential factors.',
    },
  },
  { key: 'switchOpportunity', phrases: ['switchopportunity', 'competitor volume', 'competitive volume', 'competitor claims', 'competitors volume', 'switch opportunity', 'switching opportunity', 'conquest', 'conquest opportunity'] },
  { key: 'brandTrend', phrases: ['brandtrend', 'share trend', 'brand trend', 'brand share trend', 'share change', 'trend', 'momentum', 'share growth', 'brand growth'] },
  { key: 'brandShare', phrases: ['brandshare', 'brand share', 'share of glp1', 'share of class', 'share'] },
  { key: 'brandVolume', phrases: ['brandvolume', 'brand volume', 'brand claims', 'volume'] },
];

const UP_WORDS = new Set(['more', 'higher', 'increase', 'increased', 'increasing', 'double', 'doubled', 'doubling', 'emphasize', 'emphasise', 'upweight', 'boost', 'boosted', 'heavier', 'heavily', 'raise', 'raised', 'bigger', 'prioritize', 'prioritise']);
const DOWN_WORDS = new Set(['less', 'lower', 'lowered', 'reduce', 'reduced', 'reducing', 'decrease', 'decreased', 'deemphasize', 'downweight', 'halve', 'halved', 'half', 'cut', 'smaller', 'lighter', 'lightly']);

const NUMBER_WORDS: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

function phraseWords(s: string): string[] {
  return normalize(s).tokens.map((t) => t.t);
}

function byLengthDesc<V>(a: Phrase<V>, b: Phrase<V>): number {
  return b.words.length - a.words.length;
}

const lexiconCache = new WeakMap<DataMeta, Lexicon>();

/** Build (once per meta object) the phrase tables used by extractEntities. */
export function buildLexicon(meta: DataMeta): Lexicon {
  const cached = lexiconCache.get(meta);
  if (cached) return cached;
  const words = new Set<string>();
  const seen = new Set<string>();
  const add = <V>(list: Phrase<V>[], phrase: string, value: V, kind: string) => {
    const w = phraseWords(phrase);
    const key = `${kind}:${w.join(' ')}`;
    if (!w.length || seen.has(key)) return;
    seen.add(key);
    for (const x of w) words.add(x);
    list.push({ words: w, value });
  };

  // names first, then molecule defaults (so "liraglutide" alone means Victoza with a note, not the generic,
  // whose CMS brand string is also "Liraglutide"), then brand strings and aliases
  const products: Phrase<{ id: number; note?: string }>[] = [];
  const idByName = new Map(meta.products.map((p) => [p.name, p.id]));
  for (const p of meta.products) add(products, p.name, { id: p.id }, 'p');
  for (const m of MOLECULE_DEFAULTS) {
    const id = idByName.get(m.product);
    if (id !== undefined) add(products, m.phrase, m.note ? { id, note: m.note } : { id }, 'p');
  }
  for (const p of meta.products) {
    for (const b of p.brands) add(products, b, { id: p.id }, 'p');
    for (const a of PRODUCT_ALIASES[p.name] ?? []) add(products, a, { id: p.id }, 'p');
  }

  const stateNames: Phrase<string>[] = [];
  const stateCodes = new Map<string, string>();
  for (const s of meta.states) {
    if (NOT_A_PLACE.has(s.code)) continue;
    add(stateNames, s.name, s.code, 's');
    for (const a of STATE_ALIASES[s.code] ?? []) add(stateNames, a, s.code, 's');
    if (!NO_CODE.has(s.code) && /^[A-Z]{2}$/.test(s.code)) stateCodes.set(s.code.toLowerCase(), s.code);
  }

  const regions: Phrase<string>[] = [];
  const regionNames = new Set(meta.states.map((s) => s.region));
  for (const [name, phrases] of Object.entries(REGION_PHRASES)) {
    if (!regionNames.has(name)) continue;
    for (const p of phrases) add(regions, p, name, 'r');
  }

  const specialties: Phrase<string>[] = [];
  const groups = new Set(meta.specialtyGroups.map((g) => g.name));
  for (const [group, phrases] of Object.entries(SPECIALTY_PHRASES)) {
    if (!groups.has(group)) continue;
    add(specialties, group, group, 'sp');
    for (const p of phrases) add(specialties, p, group, 'sp');
  }

  const factors: Phrase<{ key: FactorKey; note?: string }>[] = [];
  for (const f of FACTOR_PHRASES) {
    for (const p of f.phrases) {
      const note = f.notes?.[p];
      add(factors, p, note ? { key: f.key, note } : { key: f.key }, 'f');
    }
  }

  const productNames = new Map(meta.products.map((p) => [p.id, p.name]));
  const stateNameOf = new Map(meta.states.map((s) => [s.code, s.name]));
  const lex: Lexicon = {
    meta,
    firstYear: Math.min(...meta.years),
    latestYear: meta.latestYear,
    products: products.sort(byLengthDesc),
    stateNames: stateNames.sort(byLengthDesc),
    stateCodes,
    regions: regions.sort(byLengthDesc),
    specialties: specialties.sort(byLengthDesc),
    factors: factors.sort(byLengthDesc),
    words,
    productName: (id) => productNames.get(id) ?? `product ${id}`,
    stateName: (code) => stateNameOf.get(code) ?? code,
    regionStates: (region) => meta.states.filter((s) => s.region === region).map((s) => s.code).sort(),
  };
  lexiconCache.set(meta, lex);
  return lex;
}

// ---------- matching helpers ----------

interface Span<V> {
  value: V;
  at: number;
  end: number;
}

/** Longest-first, left-to-right, non-overlapping phrase matches over unused tokens. Marks matches as used. */
function matchPhrases<V>(toks: string[], phrases: Phrase<V>[], used: boolean[], accept?: (s: Span<V>) => boolean): Span<V>[] {
  const out: Span<V>[] = [];
  for (let i = 0; i < toks.length; i++) {
    if (used[i]) continue;
    for (const p of phrases) {
      const n = p.words.length;
      if (i + n > toks.length) continue;
      let ok = true;
      for (let k = 0; k < n && ok; k++) ok = !used[i + k] && toks[i + k] === p.words[k];
      if (!ok) continue;
      const span = { value: p.value, at: i, end: i + n };
      if (accept && !accept(span)) continue;
      out.push(span);
      for (let k = 0; k < n; k++) used[i + k] = true;
      i += n - 1;
      break;
    }
  }
  return out;
}

/** The words as typed for tokens [at, end); tokens split from one word appear once. */
function termOf(tokens: Token[], at: number, end: number): string {
  const raws: string[] = [];
  for (let i = at; i < end && i < tokens.length; i++) {
    const r = tokens[i]!.raw;
    if (raws[raws.length - 1] !== r) raws.push(r);
  }
  return raws.join(' ');
}

function numberAt(tok: string | undefined): number | null {
  if (!tok) return null;
  if (/^\d+$/.test(tok)) return Number(tok);
  return NUMBER_WORDS[tok] ?? null;
}

function capitalize(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

// ---------- pid ----------

const CROCKFORD6 = /^[0-9A-HJKMNP-TV-Z]{6}$/;
const PID_PREFIX = new Set(['hcp', 'pid', 'id']);

/**
 * A pid is 6 Crockford base32 characters (SPEC 2). Accepted when it
 *  - mixes digits and letters ("7F3A2C", "7f3a2c"), with or without the "HCP" prefix;
 *  - is all digits and follows "HCP", "pid" or "id" (so "100000 claims" is never a pid);
 *  - is all letters, written in capitals in a sentence that is not all capitals, and not a word we know.
 * After a prefix, Crockford's reading rules apply: I and L are 1, O is 0.
 */
function findPid(tokens: Token[], shouting: boolean, known: ReadonlySet<string>): Span<string> | null {
  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i]!.raw.replace(/'s?$/i, '');
    if (raw.length !== 6 || !/^[0-9A-Za-z]{6}$/.test(raw)) continue;
    const prefixed = PID_PREFIX.has(tokens[i - 1]?.t ?? '');
    let up = raw.toUpperCase();
    if (prefixed && /\d/.test(up)) up = up.replace(/[IL]/g, '1').replace(/O/g, '0');
    if (!CROCKFORD6.test(up)) continue;
    if (/^(?:19|20)\d\d[QH]\d$/.test(up) || /^(?:FY|CY)\d{4}$/.test(up)) continue;
    const hasDigit = /\d/.test(up);
    const hasLetter = /[A-Z]/.test(up);
    const ok =
      (hasDigit && hasLetter) ||
      (hasDigit && prefixed) ||
      (!hasDigit && raw === up && !known.has(raw.toLowerCase()) && (!shouting || prefixed));
    if (ok) return { value: up, at: i, end: i + 1 };
  }
  return null;
}

// ---------- years ----------

const LIST_AFTER = new Set(['list', 'lists', 'target', 'targets', 'targeting', 'decile', 'deciles', 'call']);
/** "built in 2021", "based on 2021", "list from 2021", "deciles of 2021" name the list year; "list in 2023" does not */
const LIST_BUILT = new Set(['built', 'made', 'created', 'based', 'drawn', 'pulled']);
const LIST_NOUN = new Set(['list', 'lists', 'deciles']);
const SINCE_BEFORE = new Set(['since', 'from', 'after', 'between', 'starting']);
const UNTIL_BEFORE = new Set(['to', 'through', 'thru', 'until', 'till']);
/** "versus last year" names the comparison baseline, which every answer already uses */
const COMPARE_BEFORE = new Set(['vs', 'versus', 'than', 'against', 'compared', 'to', 'with', 'over', 'on']);
const COUNT_AFTER = new Set(['claims', 'claim', 'hcps', 'prescribers', 'writers', 'patients', 'doctors', 'scripts', 'prescriptions', 'units']);

function yearRole(toks: string[], at: number, end: number): YearRole {
  const prev = toks[at - 1] ?? '';
  const prev2 = toks[at - 2] ?? '';
  if (LIST_AFTER.has(toks[end] ?? '')) return 'list';
  if (prev === 'list' || prev === 'lists') return 'list';
  if (['in', 'on', 'from', 'of', 'for'].includes(prev) && LIST_BUILT.has(prev2)) return 'list';
  if (['from', 'of', 'for'].includes(prev) && LIST_NOUN.has(prev2)) return 'list';
  if (SINCE_BEFORE.has(prev)) return 'since';
  if (prev === 'in' && prev2 === 'starting') return 'since';
  // "2021 to 2023": the first year of a range
  if (UNTIL_BEFORE.has(toks[end] ?? '') && /^(?:19|20)\d\d$/.test(toks[end + 1] ?? '')) return 'since';
  if (UNTIL_BEFORE.has(prev)) return 'until';
  if (prev === 'and' && toks.slice(0, at).includes('between')) return 'until';
  return 'plain';
}

const PERIOD_UNITS: Record<string, Period> = { month: 'month', week: 'week', quarter: 'quarter', qtr: 'quarter', day: 'day' };
const PERIOD_WORDS: Record<string, Period> = {
  monthly: 'month', mtd: 'month', weekly: 'week', wtd: 'week', quarterly: 'quarter', qtd: 'quarter',
  q1: 'quarter', q2: 'quarter', q3: 'quarter', q4: 'quarter', today: 'day', yesterday: 'day', daily: 'day',
};

function periodAt(a: string, b: string): { period: Period; len: number } | null {
  const unit = PERIOD_UNITS[b];
  if (unit && ['this', 'last', 'past', 'current', 'previous'].includes(a)) return { period: unit, len: 2 };
  const word = PERIOD_WORDS[a];
  return word ? { period: word, len: 1 } : null;
}

// ---------- roles, direction, deciles ----------

const COMPETITOR_BEFORE = new Set(['to', 'vs', 'versus', 'against', 'than', 'toward', 'towards']);
/** "what happened to Mounjaro": after these, "to" names the subject, not a competitor */
const TO_SUBJECT_AFTER = new Set(['new', 'happened', 'happening', 'happens', 'happen']);
const BRAND_BEFORE = new Set(['from']);
const TAKING_AFTER = new Set(['taking', 'take', 'takes', 'took', 'stealing', 'steal', 'stole', 'eating', 'winning', 'win', 'won', 'beating', 'gaining', 'outselling', 'grabbing', 'poaching']);

/**
 * Product roles. After "to", "vs", "against" or "than" a product is the competitor; after "from" it is the
 * brand losing claims ("switched from Trulicity to Mounjaro"). When "we" or "our" appear, a product that is
 * "taking" or "winning" is the competitor and the brand stays the context brand. Otherwise the first product
 * named is the brand and the others are competitors.
 */
function assignRoles(e: Entities, toks: string[]): void {
  const explicit: (ProductRole | null)[] = e.products.map((p) => {
    let prev = toks[p.at - 1] ?? '';
    if (prev === 'the' || prev === 'a') prev = toks[p.at - 2] ?? '';
    // "new to Ozempic" names the brand the HCP started on; "what happened to Ozempic" the brand asked about
    if (prev === 'to' && TO_SUBJECT_AFTER.has(toks[p.at - 2] ?? '')) return 'brand';
    if (COMPETITOR_BEFORE.has(prev)) return 'competitor';
    if (BRAND_BEFORE.has(prev)) return 'brand';
    if (e.ourBrand && TAKING_AFTER.has(toks[p.end] ?? '')) return 'competitor';
    return null;
  });
  let brandTaken = explicit.includes('brand') || (e.ourBrand && explicit.includes('competitor'));
  e.products.forEach((p, i) => {
    const r = explicit[i];
    if (r) p.role = r;
    else if (!brandTaken) {
      p.role = 'brand';
      brandTaken = true;
    } else p.role = 'competitor';
  });
  const seen = new Set<number>();
  e.products = e.products.filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));
  let firstBrand = true;
  for (const p of e.products) {
    if (p.role !== 'brand') continue;
    if (!firstBrand) p.role = 'competitor';
    firstBrand = false;
  }
}

/** The up or down word nearest the first factor named (or the first one at all). */
function directionOf(toks: string[], anchor: number | null): 'up' | 'down' | null {
  let best: 'up' | 'down' | null = null;
  let bestDist = Infinity;
  toks.forEach((t, i) => {
    const d = UP_WORDS.has(t) ? 'up' : DOWN_WORDS.has(t) ? 'down' : null;
    if (!d) return;
    const dist = anchor === null ? i : Math.abs(i - anchor);
    if (dist < bestDist) {
      best = d;
      bestDist = dist;
    }
  });
  return best;
}

/**
 * Decile cut for target lists (SPEC 3.5): "deciles 6 to 10" (6), "decile 7 and up" (7), "decile 8" (8),
 * "top 3 deciles" (8), "top decile" (10), "top half" (6), "top quintile" (9).
 */
function decileOf(toks: string[], tokens: Token[]): { value: number; term: string } | null {
  const term = (i: number, len: number) => termOf(tokens, i, i + len);
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t === 'decile' || t === 'deciles') {
      const v = numberAt(toks[i + 1]);
      if (v === null || v < 1 || v > 10) continue;
      const a = toks[i + 2] ?? '';
      const b = toks[i + 3] ?? '';
      if (['to', 'through', 'thru', 'and'].includes(a) && numberAt(b) === 10) return { value: v, term: term(i, 4) };
      if (a === 'plus') return { value: v, term: term(i, 3) };
      if ((a === 'and' || a === 'or') && ['up', 'above', 'higher', 'more', 'over'].includes(b)) return { value: v, term: term(i, 4) };
      return { value: v, term: term(i, 2) };
    }
    if (t === 'top') {
      const next = toks[i + 1] ?? '';
      const v = numberAt(next);
      if (v !== null && v >= 1 && v <= 10 && ['deciles', 'decile'].includes(toks[i + 2] ?? '')) return { value: 11 - v, term: term(i, 3) };
      if (next === 'decile') return { value: 10, term: term(i, 2) };
      if (next === 'half') return { value: 6, term: term(i, 2) };
      if (next === 'quintile') return { value: 9, term: term(i, 2) };
    }
  }
  return null;
}

// ---------- extraction ----------

/**
 * Extract entities from a normalized question. `known` is the router vocabulary (used by the pid guard).
 * `anchorYear` is the year selected in the app: relative years ("this year", "last year", "2 years ago")
 * count from it, not from the calendar (SPEC 5, time words). Without one they count from the latest data year.
 */
export function extractEntities(n: Normalized, lex: Lexicon, known: ReadonlySet<string> = new Set(), anchorYear?: number): Entities {
  const tokens = n.tokens;
  const toks = tokens.map((t) => t.t);
  const used = toks.map(() => false);
  const latest = lex.latestYear;
  const first = lex.firstYear;
  const anchor = anchorYear !== undefined && anchorYear >= first && anchorYear <= latest ? anchorYear : latest;
  // SPEC 5: when the selected year is not the latest, the note names the latest public year too
  const latestToo = anchor === latest ? '' : ` The latest public year is ${latest}.`;
  const notes: string[] = [];
  const spans: { at: number; end: number; tag: string }[] = [];
  const take = (at: number, end: number, tag: string) => {
    for (let k = at; k < end; k++) used[k] = true;
    spans.push({ at, end, tag });
  };
  const note = (text: string) => {
    if (!notes.includes(text)) notes.push(text);
  };
  const e: Entities = {
    products: [], ourBrand: false, national: false, states: [], regions: [], years: [], futureYears: [],
    futureWords: [], futureAt: null, earlyYears: [], period: null, specialties: [], pid: null, factors: [],
    direction: null, minDecile: null, notes, masked: [], maskedAt: [],
  };
  const future = (at: number) => {
    if (e.futureAt === null || at < e.futureAt) e.futureAt = at;
  };
  /** a relative year: kept when it is a data year; before the data, a note and the selected year stands */
  const relativeYear = (value: number, role: YearRole, term: string, at: number, text: string) => {
    if (value < first) {
      note(`"${capitalize(term)}" would be ${value}, before the data starts in ${first}.`);
      return;
    }
    e.years.push({ value, role, term, at, relative: true });
    note(text);
  };

  // 1. pid, so its characters are never read as anything else
  const pid = findPid(tokens, n.shouting, known);
  if (pid) {
    e.pid = { value: pid.value, term: tokens[pid.at]!.raw, at: pid.at };
    take(pid.at, pid.end, '<pid>');
  }

  // 2. relative years and periods
  for (let i = 0; i < toks.length; i++) {
    if (used[i]) continue;
    const [a, b, c] = [toks[i]!, toks[i + 1] ?? '', toks[i + 2] ?? ''];
    const prev = toks[i - 1] ?? '';
    const term = (len: number) => termOf(tokens, i, i + len);
    const listAfter = (len: number) => LIST_AFTER.has(toks[i + len] ?? '');

    // "next year", "next quarter": a forecast, refused as the future whatever year is selected
    if (a === 'next' && (b === 'year' || b === 'years' || PERIOD_UNITS[b])) {
      e.futureWords.push(term(2));
      future(i);
      take(i, i + 2, '<year>');
      i += 1;
      continue;
    }
    // "the latest year": the data's latest year, whatever year is selected
    if (a === 'latest' && b === 'year') {
      e.years.push({ value: latest, role: listAfter(2) ? 'list' : 'plain', term: term(2), at: i, relative: true });
      note(`"${capitalize(term(2))}" is read as ${latest}, the latest year of public data.`);
      take(i, i + 2, '<year>');
      i += 1;
      continue;
    }
    // "this year", "current year", "year to date", "ytd": the year selected in the app
    const thisLen = (a === 'this' || a === 'current') && b === 'year' ? 2 : a === 'ytd' ? 1 : a === 'year' && b === 'to' && c === 'date' ? 3 : 0;
    if (thisLen) {
      relativeYear(anchor, listAfter(thisLen) ? 'list' : 'plain', term(thisLen), i, `"${capitalize(term(thisLen))}" is read as ${anchor}, the year selected in the app.${latestToo}`);
      take(i, i + thisLen, '<year>');
      i += thisLen - 1;
      continue;
    }
    // "last year": the year before the selected one, unless it is the comparison baseline ("versus last year")
    if (a === 'last' && b === 'year') {
      if (COMPARE_BEFORE.has(prev) && !listAfter(2)) {
        take(i, i + 2, '<year>');
      } else {
        const role: YearRole = listAfter(2) ? 'list' : prev === 'since' || prev === 'from' ? 'since' : 'plain';
        relativeYear(anchor - 1, role, term(2), i, `"${capitalize(term(2))}" is read as ${anchor - 1}, the year before the one selected in the app (${anchor}).${latestToo}`);
        take(i, i + 2, '<year>');
      }
      i += 1;
      continue;
    }
    // "2 years ago", "a year ago"
    const nAgo = numberAt(a);
    if (nAgo !== null && (b === 'years' || b === 'year') && c === 'ago') {
      const v = anchor - nAgo;
      relativeYear(v, listAfter(3) ? 'list' : 'plain', term(3), i, `"${capitalize(term(3))}" is read as ${v}, counting back from ${anchor}, the year selected in the app.`);
      take(i, i + 3, '<year>');
      i += 2;
      continue;
    }
    // "the last 3 years", "past two years": a range ending in the selected year
    const nLast = numberAt(b);
    if ((a === 'last' || a === 'past' || a === 'previous') && nLast !== null && nLast > 1 && (c === 'years' || c === 'yrs')) {
      const v = Math.max(first, anchor - nLast);
      e.years.push({ value: v, role: 'since', term: term(3), at: i, relative: true });
      note(`"The ${a} ${b} years" is read as ${v} to ${anchor}.`);
      take(i, i + 3, '<year>');
      i += 2;
      continue;
    }
    // periods finer than a year: the selected year's annual data; the router adds the note, which names the
    // years the skill compares
    const p = periodAt(a, b);
    if (p) {
      e.period = e.period ?? p.period;
      take(i, i + p.len, '<year>');
      i += p.len - 1;
    }
  }

  // 3. explicit years ("2019 claims" is a count, not a year)
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (used[i] || !/^(?:19|20)\d\d$/.test(t) || COUNT_AFTER.has(toks[i + 1] ?? '')) continue;
    const v = Number(t);
    take(i, i + 1, '<year>');
    if (v > latest) {
      e.futureYears.push(v);
      future(i);
    } else if (v < first) e.earlyYears.push(v);
    else e.years.push({ value: v, role: yearRole(toks, i, i + 1), term: tokens[i]!.raw, at: i, relative: false });
  }

  // 4. products and molecules
  for (const s of matchPhrases(toks, lex.products, used)) {
    if (s.value.note) note(s.value.note);
    e.products.push({ id: s.value.id, role: 'brand', term: termOf(tokens, s.at, s.end), at: s.at, end: s.end });
    spans.push({ at: s.at, end: s.end, tag: '<product>' });
  }

  // 5. states by name
  const codeAt = new Set<number>(); // last token of every state found, for lists like "Ohio and ky"
  for (const s of matchPhrases(toks, lex.stateNames, used)) {
    e.states.push({ code: s.value, term: termOf(tokens, s.at, s.end), at: s.at });
    spans.push({ at: s.at, end: s.end, tag: '<state>' });
    codeAt.add(s.end - 1);
  }

  // 6a. region abbreviations before state codes: "NE states", "the NE" (REGION_CODES)
  for (let i = 0; i < toks.length; i++) {
    const name = used[i] ? undefined : REGION_CODES[toks[i]!];
    if (!name || !lex.regionStates(name).length) continue;
    if (!REGION_NOUNS.has(toks[i + 1] ?? '') && toks[i - 1] !== 'the') continue;
    e.regions.push({ name, term: tokens[i]!.raw, at: i });
    take(i, i + 1, '<region>');
  }

  // 6b. states by two letter code (guards above STRICT_CODES)
  for (let i = 0; i < toks.length; i++) {
    const code = used[i] ? undefined : lex.stateCodes.get(toks[i]!);
    if (!code) continue;
    const raw = tokens[i]!.raw;
    const prev = toks[i - 1] ?? '';
    const next = toks[i + 1];
    const afterIn = prev === 'in' || (prev === 'of' && toks[i - 2] === 'state');
    const listed = ['and', 'or', 'vs', 'versus', 'plus'].includes(prev) && codeAt.has(i - 2);
    const capital = raw === code && !n.shouting;
    let ok = false;
    if (afterIn || listed) {
      ok = capital || !WORD_CODES.has(toks[i]!) || next === undefined || CODE_FOLLOWERS.has(next) || /^\d{4}$/.test(next);
    } else if (capital) {
      ok = !STRICT_CODES.has(code) && !(START_WORD_CODES.has(code) && i === 0);
    }
    if (!ok) continue;
    codeAt.add(i);
    e.states.push({ code, term: raw, at: i });
    take(i, i + 1, '<state>');
  }

  // 7. Census regions ("went south" is an idiom, not the South)
  for (const s of matchPhrases(toks, lex.regions, used, (sp) => !REGION_IDIOM_BEFORE.has(toks[sp.at - 1] ?? ''))) {
    e.regions.push({ name: s.value, term: termOf(tokens, s.at, s.end), at: s.at });
    spans.push({ at: s.at, end: s.end, tag: '<region>' });
  }
  e.regions.sort((x, y) => x.at - y.at);

  // 8. specialties; a capital "PA" that is not "in PA" is a physician assistant
  for (const s of matchPhrases(toks, lex.specialties, used)) {
    e.specialties.push({ group: s.value, term: termOf(tokens, s.at, s.end), at: s.at });
    spans.push({ at: s.at, end: s.end, tag: '<specialty>' });
  }
  for (let i = 0; i < toks.length; i++) {
    if (used[i] || toks[i] !== 'pa' || tokens[i]!.raw !== 'PA') continue;
    e.specialties.push({ group: 'Physician Assistant', term: 'PA', at: i });
    take(i, i + 1, '<specialty>');
  }

  // 9. national scope and "our brand" words ("US" in capitals is the country, "us" the brand team)
  toks.forEach((t, i) => {
    if (used[i]) return;
    const raw = tokens[i]!.raw;
    const next = toks[i + 1];
    if (
      ['national', 'nationally', 'nationwide', 'countrywide', 'usa', 'nation'].includes(t) ||
      (t === 'us' && raw === 'US' && !n.shouting) ||
      (t === 'country' && ['the', 'whole', 'entire'].includes(toks[i - 1] ?? '')) ||
      (t === 'united' && next === 'states') ||
      (t === 'all' && next === 'states')
    ) e.national = true;
    if (['our', 'ours', 'we', 'my'].includes(t) || (t === 'us' && raw !== 'US')) e.ourBrand = true;
  });

  // 10. product roles need "our brand" first
  assignRoles(e, toks);

  // 11. factors; not consumed, because factor words also carry intent ("share", "growth")
  for (const s of matchPhrases(toks, lex.factors, used.slice())) {
    e.factors.push({ key: s.value.key, term: termOf(tokens, s.at, s.end), at: s.at, ...(s.value.note ? { note: s.value.note } : {}) });
  }
  e.direction = directionOf(toks, e.factors[0]?.at ?? null);
  e.minDecile = decileOf(toks, tokens);

  // 12. masked tokens for intent cues: each entity span becomes one placeholder
  spans.sort((x, y) => x.at - y.at);
  const tagAt = new Map(spans.map((s) => [s.at, s]));
  for (let i = 0; i < toks.length; i++) {
    const sp = tagAt.get(i);
    e.maskedAt.push(i);
    if (sp) {
      e.masked.push(sp.tag);
      i = sp.end - 1;
    } else {
      e.masked.push(toks[i]!);
    }
  }
  return e;
}
