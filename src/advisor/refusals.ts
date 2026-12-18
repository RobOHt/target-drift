/**
 * Ask, step 3: out of scope questions (SPEC 5), detected before any routing.
 *
 * Each rule lists cue phrases (the language of cues.ts, matched on the masked tokens so product names never
 * trigger anything) and "unless" phrases that cancel a false hit ("brand names" is not an identity request,
 * "spend time" is not spend). Rules are checked in a fixed order, most fundamental first, and the first match
 * wins:
 *
 *   identity      prescriber names, NPIs, contact details
 *   new_rx        NBRx, NRx, new patients, refills
 *   patient       anything at patient level
 *   payer         commercial, Medicaid, cash, payer mix, formulary
 *   price         price, rebates, spend, cost effectiveness
 *   other_class   drugs outside the GLP-1/GIP class
 *   future_year   years after the latest data year, forecasts and predictions
 *   unknown       off topic requests, and requests to take an action
 *
 * The answer gives the reason in plain words and the closest question Ask can answer, filled with the
 * question's own brand, state and pid so it is one click away. A router test checks that every alternative
 * routes to a skill.
 */
import type { AskContext, RefusalCategory } from '../engine/types';
import { compileCue, cueIndex, type Cue } from './cues';
import type { Entities, Lexicon } from './entities';
import type { Normalized } from './normalize';

export interface Refusal {
  category: RefusalCategory;
  reason: string;
  alternative: string;
  /** the words that triggered the rule, as typed */
  matched: string;
}

interface Slots {
  brand: string;
  /** " in Ohio", " in the Midwest" or "" */
  geoIn: string;
  first: number;
  latest: number;
  term: string;
  pid: string | null;
  factorPhrase: string | null;
}

interface Rule {
  category: RefusalCategory;
  cues: string[];
  unless?: string[];
  reason: (s: Slots) => string;
  alternative: (s: Slots) => string;
}

const RULES: Rule[] = [
  {
    category: 'identity',
    cues: [
      'npi', 'npis', 'name', 'names', 'named', 'phone', 'telephone', 'email', 'emails', 'fax', 'linkedin',
      'office|mailing|street|home|practice|their|his|her address', 'address|addresses of', 'contact', 'contacts',
      'who is <pid>', 'who is hcp', 'who is dr', 'dr', 'doctor named', 'real name', 'unmask', 'deanonymize',
      'reidentify', 're identify', 'identity of', 'identify the prescriber|doctor|hcp|physician', 'which doctor is',
      'reach out to',
    ],
    unless: [
      'brand|product|drug|generic|state|specialty|file|column|field|segment|factor|skill|app name|names|named',
      'name|names of the brand|brands|product|products|drug|drugs|state|states|specialty|specialties|segment|segments|factor|factors',
    ],
    reason: () =>
      'Ask does not show or look up prescriber names, NPIs or contact details. HCPs appear under a 6 character pseudonymous id (pid) with specialty, city and state. To match your own NPI list, use the upload on the Drift page; matching runs in your browser.',
    alternative: (s) => (s.pid ? `Why does HCP ${s.pid} have the score it has?` : `Which high value HCPs are we missing${s.geoIn}?`),
  },
  {
    category: 'new_rx',
    cues: [
      'nbrx', 'nbrxs', 'nrx', 'nrxs', 'new to brand', 'ntb', 'new prescriptions', 'new prescription', 'new scripts',
      'new script', 'new rx', 'new rxs', 'new patients', 'new patient', 'new starts', 'new start', 'patient starts',
      'therapy starts', 'first fill', 'first fills', 'new to therapy', 'new users', 'new user', 'naive patients',
      'treatment naive', 'refills', 'refill',
    ],
    reason: () =>
      'Medicare Part D public files count claims, which include refills, per prescriber per year. They have no new prescription, new to brand or new patient measure, so NRx, NBRx and patient starts cannot be computed. The closest measure is new writers: prescribers who reached 11 or more claims of a brand after none the year before.',
    alternative: (s) => `Who started writing ${s.brand}${s.geoIn}?`,
  },
  {
    category: 'patient',
    cues: [
      'patient', 'patients', 'beneficiary', 'beneficiaries', 'benes', 'enrollees', 'adherence', 'adherent', 'persistence',
      'persistency', 'compliance', 'discontinuation', 'discontinue', 'discontinued', 'stopped therapy', 'refill rate',
      'refill rates', 'patient age', 'age group', 'age groups', 'ages', 'by age', 'age band', 'age bands', 'gender', 'sex',
      'bmi', 'a1c', 'hba1c', 'diagnosis', 'diagnoses', 'diagnosed', 'comorbidity', 'comorbidities', 'demographics',
      'demographic', 'race', 'ethnicity', 'side effects', 'adverse events', 'outcomes', 'dose', 'doses', 'dosing',
      'dosage', 'titration', 'titrate', 'icd', 'icd10',
    ],
    reason: () =>
      'Public prescriber files are aggregated to prescriber, drug and year. They contain no patient level data such as age, diagnosis, dose, adherence or persistence.',
    alternative: (s) => `Where did the ${s.brand} prescribers we lost${s.geoIn} go?`,
  },
  {
    category: 'payer',
    cues: [
      'commercial claims|patients|insurance|plans|plan|payers|payer|lives|share|data|business|segment|market|book|channel|coverage|volume|population',
      'commercially insured', 'commercial and|or|vs|versus medicaid|medicare', 'in commercial', 'medicaid', 'cash',
      'self pay', 'out of pocket', 'payer', 'payers', 'payor', 'payors', 'insurance', 'insurer', 'insurers', 'insured',
      'uninsured', 'pbm', 'pbms', 'formulary', 'formularies', 'prior authorization', 'prior auth', 'step edit',
      'step therapy', 'copay', 'copays', 'co pay', 'covered lives', 'plan mix', 'channel mix', 'tricare',
      'medicare advantage', 'pdp', 'part b', 'part c', 'medigap', 'coupon', 'coupons', 'savings card', 'all payer',
      'all payers', 'non medicare',
    ],
    reason: () =>
      'The data is Medicare Part D only, which covers about 80% of Medicare beneficiaries. It has no commercial, Medicaid or cash claims and no plan level detail, so payer mix cannot be shown.',
    alternative: (s) => `Is ${s.brand} gaining or losing share${s.geoIn}?`,
  },
  {
    category: 'price',
    cues: [
      'price', 'prices', 'pricing', 'priced', 'cost', 'costs', 'costly', 'spend', 'spending', 'spent', 'dollars',
      'dollar', 'usd', 'revenue', 'revenues', 'sales dollars', 'net sales', 'gross sales', 'wac', 'rebate', 'rebates',
      'rebating', 'discount', 'discounts', 'gross to net', 'gtn', 'cost effective', 'cost effectiveness', 'icer', 'qaly',
      'qalys', 'roi', 'return on investment', 'reimbursement', 'margin', 'margins', 'profit', 'profits',
      'profitability', 'expensive', 'cheaper', 'cheap', 'affordability', 'affordable', 'budget impact', 'money',
    ],
    unless: ['spend|spending|spent ... time|effort|calls|visits|days|hours'],
    reason: () =>
      'This app loads claim counts only. Drug costs are not loaded, and public data has no net prices, rebates or discounts, so price, spend and cost effectiveness questions cannot be answered.',
    alternative: (s) => `Is ${s.brand} gaining or losing share${s.geoIn}?`,
  },
  {
    category: 'other_class',
    cues: [
      'insulin', 'insulins', 'sglt2', 'sglt2s', 'sglt2i', 'sglt', 'jardiance', 'empagliflozin', 'farxiga', 'dapagliflozin',
      'invokana', 'canagliflozin', 'steglatro', 'ertugliflozin', 'dpp4', 'dpp4s', 'dpp4i', 'januvia', 'sitagliptin',
      'janumet', 'tradjenta', 'linagliptin', 'onglyza', 'saxagliptin', 'metformin', 'glucophage', 'sulfonylurea',
      'sulfonylureas', 'glipizide', 'glimepiride', 'glyburide', 'pioglitazone', 'actos', 'tzd', 'tzds', 'statin',
      'statins', 'lipitor', 'atorvastatin', 'crestor', 'rosuvastatin', 'eliquis', 'apixaban', 'xarelto', 'rivaroxaban',
      'entresto', 'humira', 'keytruda', 'lantus', 'basaglar', 'tresiba', 'toujeo', 'levemir', 'novolog', 'humalog',
      'semglee', 'contrave', 'qsymia', 'phentermine', 'oncology', 'antidepressant', 'antidepressants', 'biologic',
      'biologics', 'vaccine', 'vaccines', 'opioid', 'opioids', 'orforglipron',
    ],
    reason: (s) =>
      `Ask covers the GLP-1/GIP class only: 14 products such as Ozempic, Mounjaro and Trulicity. ${s.term} is outside that class, so its claims are not loaded.`,
    alternative: (s) => `Is ${s.brand} gaining or losing share${s.geoIn}?`,
  },
  {
    category: 'future_year',
    cues: [
      'forecast', 'forecasts', 'forecasting', 'forecasted', 'predict', 'predicts', 'predicted', 'prediction',
      'predictions', 'predictive', 'projection', 'projections', 'projected', 'extrapolate', 'outlook', 'future',
      'going forward', 'expected to', 'likely to',
      'will ... keep|continue|recover|rebound|grow|decline|lose|gain|drop|fall|rise|be|switch|stop|start|overtake|surpass|reach',
      'going to keep|continue|recover|rebound|grow|decline|lose|gain|drop|fall|rise|be|switch|overtake',
    ],
    // hypothetical reweighting is the what-if skill, not a forecast
    unless: [
      'what if', 'what happens if', 'what would happen', 'what will happen', 'what would change', 'what will change',
      'would happen', 'happens if', 'if ... weight|weights|weighted|weighting|reweight|counted|count|mattered|matter',
      'weight|weights|weighting|weighted|reweight ... if',
    ],
    reason: (s) =>
      `The latest public data is for ${s.latest}. Ask reports what happened from ${s.first} to ${s.latest} and does not forecast or predict later years.`,
    alternative: (s) => `Is ${s.brand} gaining or losing share${s.geoIn}?`,
  },
  {
    category: 'unknown',
    cues: [
      'weather', 'stock market', 'stocks', 'joke', 'jokes', 'poem', 'poems', 'recipe', 'recipes', 'sports', 'football',
      'basketball', 'baseball', 'soccer', 'movie', 'movies', 'song', 'songs', 'lyrics', 'news', 'headlines', 'election',
      'politics', 'translate', 'horoscope', 'crypto', 'bitcoin', 'capital of', 'time zone', 'write code', 'python',
      'javascript', 'essay', 'cover letter', 'meaning of life',
    ],
    reason: (s) =>
      `That is outside what Ask covers. Ask answers questions about GLP-1 prescribing in Medicare Part D from ${s.first} to ${s.latest}, with a fixed set of tested analyses.`,
    alternative: (s) => `Is ${s.brand} gaining or losing share${s.geoIn}?`,
  },
];

/** Requests to act rather than to know. Ask reads data; actions go through a next step a person confirms. */
const ACTION_VERBS = new Set([
  'add', 'send', 'email', 'schedule', 'book', 'approve', 'reject', 'export', 'download', 'delete', 'remove', 'assign',
  'update', 'notify', 'text', 'message', 'remind', 'submit', 'push', 'sync', 'save', 'print', 'call', 'change', 'set',
  'apply', 'publish', 'deploy',
]);
const POLITE = new Set(['please', 'can', 'could', 'would', 'will', 'you', 'kindly', 'go', 'ahead', 'and', 'then', 'now', 'i', 'want', 'to', 'need', 'like']);
const CALL_OBJECTS = new Set(['them', 'him', 'her', 'dr', 'hcp', '<pid>', 'the', 'these', 'those', 'this']);
const WEIGHT_WORDS = new Set(['weight', 'weights', 'weighting', 'weighted', 'reweight', 'upweight', 'downweight']);

const ACTION_RULE: Rule = {
  category: 'unknown',
  cues: [],
  reason: () =>
    'Ask reads data and does not take actions. Each answer offers one next step, and changes such as new score weights go to a person for approval before they apply.',
  alternative: (s) => (s.factorPhrase ? `What if we weight ${s.factorPhrase} more heavily?` : 'What if we weight GLP-1 growth more heavily?'),
};

const FACTOR_PHRASE: Record<string, string> = {
  brandVolume: 'brand volume',
  brandTrend: 'share trend',
  brandShare: 'brand share',
  classVolume: 'GLP-1 volume',
  switchOpportunity: 'competitor volume',
  classGrowth: 'GLP-1 growth',
};

interface CompiledRule {
  rule: Rule;
  cues: Cue[];
  unless: Cue[];
}
const COMPILED: CompiledRule[] = RULES.map((rule) => ({ rule, cues: rule.cues.map(compileCue), unless: (rule.unless ?? []).map(compileCue) }));

/** Every word in the refusal tables, for the fuzzy-correction guard. */
export const REFUSAL_CUE_TEXTS: readonly string[] = RULES.flatMap((r) => [...r.cues, ...(r.unless ?? [])]);

function slots(e: Entities, ctx: AskContext, lex: Lexicon, term: string): Slots {
  const brandId = e.products.find((p) => p.role === 'brand')?.id ?? ctx.scope.brand;
  const state = e.states[0]?.code ?? (e.regions.length || e.national ? undefined : ctx.scope.state);
  const region = e.regions[0]?.name ?? (e.states.length || e.national ? undefined : ctx.scope.region);
  const geoIn = state ? ` in ${lex.stateName(state)}` : region ? ` in the ${region}` : '';
  const f = e.factors[0];
  return {
    brand: lex.productName(brandId),
    geoIn,
    first: lex.firstYear,
    latest: lex.latestYear,
    term,
    pid: e.pid?.value ?? null,
    factorPhrase: f ? FACTOR_PHRASE[f.key] ?? null : null,
  };
}

function rawTerm(n: Normalized, e: Entities, maskedIndex: number, length: number): string {
  const parts: string[] = [];
  for (let k = maskedIndex; k < maskedIndex + length && k < e.masked.length; k++) {
    const tok = n.tokens[e.maskedAt[k]!];
    if (tok && parts[parts.length - 1] !== tok.raw) parts.push(tok.raw);
  }
  const s = parts.join(' ');
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

/** The first out of scope rule the question hits, or null. */
export function detectRefusal(n: Normalized, e: Entities, ctx: AskContext, lex: Lexicon): Refusal | null {
  const m = e.masked;
  for (const { rule, cues, unless } of COMPILED) {
    if (unless.some((u) => cueIndex(m, u) >= 0)) continue;
    let hit: { at: number; len: number } | null = null;
    for (const cue of cues) {
      const at = cueIndex(m, cue);
      if (at >= 0 && (!hit || at < hit.at)) hit = { at, len: cue.segments.length === 1 ? cue.segments[0]!.length : 1 };
    }
    // future years and "next year" count for future_year even without a cue word
    if (!hit && rule.category === 'future_year' && (e.futureYears.length || e.futureWords.length)) {
      const s = slots(e, ctx, lex, e.futureWords[0] ?? String(e.futureYears[0]));
      return { category: 'future_year', reason: rule.reason(s), alternative: rule.alternative(s), matched: s.term };
    }
    // a "$" anywhere is a money question
    if (!hit && rule.category === 'price' && n.original.includes('$')) {
      const s = slots(e, ctx, lex, '$');
      return { category: 'price', reason: rule.reason(s), alternative: rule.alternative(s), matched: '$' };
    }
    if (!hit) continue;
    const term = rawTerm(n, e, hit.at, hit.len);
    const s = slots(e, ctx, lex, term);
    return { category: rule.category, reason: rule.reason(s), alternative: rule.alternative(s), matched: term };
  }
  // imperative requests to act: "Add HCP 7F3A2C to my plan", "Approve the new weights"
  let i = 0;
  while (i < m.length && POLITE.has(m[i]!)) i++;
  const verb = m[i];
  if (verb && ACTION_VERBS.has(verb)) {
    const isCall = verb === 'call' && !CALL_OBJECTS.has(m[i + 1] ?? '');
    const isWeightAsk = m.some((t) => WEIGHT_WORDS.has(t)) && !['approve', 'send', 'submit', 'apply', 'publish', 'deploy', 'save'].includes(verb);
    const isChangeQuestion = (verb === 'change' || verb === 'set') && m.some((t) => WEIGHT_WORDS.has(t));
    if (!isCall && !isWeightAsk && !isChangeQuestion) {
      const s = slots(e, ctx, lex, rawTerm(n, e, i, 1));
      return { category: 'unknown', reason: ACTION_RULE.reason(s), alternative: ACTION_RULE.alternative(s), matched: s.term };
    }
  }
  return null;
}
