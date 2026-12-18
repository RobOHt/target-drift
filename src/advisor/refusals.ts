/**
 * Ask, step 3: out of scope questions (SPEC 5), detected before any routing, and the questions Ask answers with
 * help instead of a refusal.
 *
 * Refusals are kept for the data limits SPEC 5 lists. Each rule lists cue phrases (the language of cues.ts,
 * matched on the masked tokens so product names never trigger anything) and "unless" phrases that cancel a
 * false hit ("brand names" is not an identity request, "spend time" is not spend):
 *
 *   identity      prescriber names, NPIs, contact details
 *   new_rx        NBRx, NRx, new patients, patient starts, refills
 *   patient       anything at patient level
 *   payer         commercial, Medicaid, cash, payer mix, formulary
 *   price         price, rebates, spend, cost effectiveness
 *   other_class   drugs outside the GLP-1/GIP class
 *   future_year   years after the latest data year, forecasts and predictions
 *
 * When two categories match, the one whose cue comes first in the question wins ("rebates at the big 3 PBMs"
 * is price, "PBM rebates" is payer); on a tie, the order above. The answer gives the reason in plain words and
 * the closest question Ask can answer, filled with the question's own brand, state and pid so it is one click
 * away. A router test checks that every alternative routes to a skill.
 *
 * Then, still before any intent is scored, three kinds of question get help, not a refusal (SPEC 5; the
 * `unknown` refusal category is no longer used). The help says what Ask cannot do, why, and the closest thing
 * it can, as questions that run:
 *
 *   off_topic     weather, jokes, code
 *   no_data       data the app does not have: rep activity, calls, CRM, quota, territories by rep
 *   action        requests to act: "send", "email this", "add them to my plan", "approve the weights"
 */
import type { AskContext, RefusalCategory } from '../engine/types';
import { compileCue, cueIndex, type Cue } from './cues';
import type { Entities, Lexicon } from './entities';
import { normalize, type Normalized } from './normalize';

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
  /** the question is about starting therapy ("patients started") */
  starts: boolean;
  /** the question is about patients switching, stopping or staying on therapy */
  switching: boolean;
}

interface Rule {
  category: Exclude<RefusalCategory, 'unknown'>;
  cues: string[];
  unless?: string[];
  reason: (s: Slots) => string;
  alternative: (s: Slots) => string;
}

const RULES: Rule[] = [
  {
    category: 'identity',
    cues: [
      'npi', 'npis', 'name', 'names', 'named', 'phone', 'telephone', 'fax', 'linkedin',
      // "email" needs a target ("email addresses", "emails of", "their email"); "email this to my RBD" is a request to act
      'email|emails|mail address|addresses', 'email|emails of|for', 'their|his|her|whose email|emails', 'email|emails list|lists',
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
      'patient|patients start|starts|started|starting|began|begin|beginning', 'therapy starts', 'first fill',
      'first fills', 'new to therapy', 'new users', 'new user', 'naive patients', 'treatment naive', 'refills', 'refill',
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
    // the closest prescriber level analysis: starting is new writers, switching or stopping is lost_to
    alternative: (s) =>
      s.starts
        ? `Who started writing ${s.brand}${s.geoIn}?`
        : s.switching
          ? `Where did the ${s.brand} prescribers we lost${s.geoIn} go?`
          : `Is ${s.brand} gaining or losing share${s.geoIn}?`,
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
];

// ---------- questions that get help instead ----------

export type UnsupportedReason = 'off_topic' | 'no_data' | 'action';

export interface Unsupported {
  reason: UnsupportedReason;
  message: string;
  /** questions that route to a skill, closest first */
  suggestions: string[];
  /** the words that triggered the rule, as typed */
  matched: string;
}

const OFF_TOPIC_CUES = [
  'weather', 'stock market', 'stocks', 'joke', 'jokes', 'poem', 'poems', 'recipe', 'recipes', 'sports', 'football',
  'basketball', 'baseball', 'soccer', 'movie', 'movies', 'song', 'songs', 'lyrics', 'news', 'headlines', 'election',
  'politics', 'translate', 'horoscope', 'crypto', 'bitcoin', 'capital of', 'time zone', 'write code', 'python',
  'javascript', 'essay', 'cover letter', 'meaning of life',
];

/** Data the app does not have: rep and call activity, CRM, quota, territory alignment (SPEC 5). */
const NO_DATA_CUES = [
  'crm', 'veeva', 'salesforce',
  'call|calls activity|activities|volume|count|counts|log|logs|logged|made|completed|frequency|reach|attainment|notes|history|data',
  'sales call|calls', 'behind|ahead on calls|visits|quota|quotas|goal|goals',
  // nouns only: "reps call on" is a visit to plan, which the call plan answers
  'rep|reps|representative|representatives ... calls|visits|activity|activities|quota|quotas|performance|productivity|coverage|reach|frequency|samples|attainment|ranking|rankings|leaderboard|behind|ahead|calendar',
  'which|what|who of my|our reps|representatives', 'which|what rep|reps', 'how many calls|visits',
  'my|our team|teams ... calls|visits|activity|activities|quota|quotas',
  'territories|territory by rep|reps|representative', 'territory alignment', 'zip to territory',
  'quota', 'quotas', 'incentive compensation', 'incentive comp', 'sample drops', 'speaker program|programs', 'detailing',
];

/** Requests to act rather than to know, by what they ask Ask to do. Ask reads data; actions go through a person. */
type ActionKind = 'change' | 'send' | 'schedule' | 'export';
const ACTION_VERBS: Record<string, ActionKind> = {
  add: 'change', remove: 'change', delete: 'change', assign: 'change', approve: 'change', reject: 'change',
  update: 'change', change: 'change', set: 'change', apply: 'change', publish: 'change', deploy: 'change',
  submit: 'change', save: 'change', push: 'change', sync: 'change',
  send: 'send', email: 'send', text: 'send', message: 'send', notify: 'send', forward: 'send',
  schedule: 'schedule', book: 'schedule', remind: 'schedule', call: 'schedule',
  export: 'export', download: 'export', print: 'export',
};
const POLITE = new Set(['please', 'can', 'could', 'would', 'will', 'you', 'kindly', 'go', 'ahead', 'and', 'then', 'now', 'i', 'want', 'to', 'need', 'like']);
const CALL_OBJECTS = new Set(['them', 'him', 'her', 'dr', 'hcp', '<pid>', 'the', 'these', 'those', 'this']);
const WEIGHT_WORDS = new Set(['weight', 'weights', 'weighting', 'weighted', 'reweight', 'upweight', 'downweight']);

const ACTION_MESSAGE: Record<ActionKind, string> = {
  change:
    'Ask reads the data and does not change plans, lists or weights itself. To change who the call plan puts first, try new weights in What if and use Send for approval; a person approves the change before it applies. Ask can show what a change would do.',
  send: 'Ask does not send email or messages. To share an answer, copy the page link: it asks the same question again with the same brand, year and territory.',
  schedule: "Ask does not schedule calls, meetings or reminders. The call plan lists who to see and why, in priority order, and Ask can explain any HCP's rank.",
  export: 'Ask does not export or print files. Every answer shows the SQL that produced it under Show SQL, and the same question gives the same answer id.',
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
const OFF_TOPIC = OFF_TOPIC_CUES.map(compileCue);
const NO_DATA = NO_DATA_CUES.map(compileCue);

/** Every word in the refusal and help tables, for the fuzzy-correction guard. */
export const REFUSAL_CUE_TEXTS: readonly string[] = [...RULES.flatMap((r) => [...r.cues, ...(r.unless ?? [])]), ...OFF_TOPIC_CUES, ...NO_DATA_CUES];

const START_WORDS = new Set(['start', 'starts', 'started', 'starting', 'begin', 'began', 'beginning', 'initiate', 'initiated', 'initiating', 'initiation']);
const SWITCH_WORDS = new Set([
  'switch', 'switches', 'switched', 'switching', 'stop', 'stopped', 'stopping', 'discontinue', 'discontinued',
  'discontinuation', 'drop', 'dropped', 'dropping', 'adherence', 'adherent', 'persistence', 'persistency', 'persist',
  'compliance', 'churn', 'churned', 'quit', 'quitting',
]);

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
    starts: e.masked.some((t) => START_WORDS.has(t)),
    switching: e.masked.some((t) => SWITCH_WORDS.has(t)),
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

/** The earliest match of any cue, as a token index with the words as typed, or null. */
function earliest(n: Normalized, e: Entities, cues: Cue[]): { at: number; term: string } | null {
  let hit: { at: number; len: number } | null = null;
  for (const cue of cues) {
    const at = cueIndex(e.masked, cue);
    if (at >= 0 && (!hit || at < hit.at)) hit = { at, len: cue.segments.length === 1 ? cue.segments[0]!.length : 1 };
  }
  return hit ? { at: e.maskedAt[hit.at] ?? hit.at, term: rawTerm(n, e, hit.at, hit.len) } : null;
}

/** Token index of the first "$" in the question (what follows it), or null. */
function dollarAt(n: Normalized): number | null {
  const i = n.original.indexOf('$');
  return i < 0 ? null : normalize(n.original.slice(0, i)).tokens.length;
}

/** Where a rule first matches: its earliest cue, or (without a cue word) a future year or a "$". */
function firstHit(n: Normalized, e: Entities, c: CompiledRule): { at: number; term: string } | null {
  const hit = earliest(n, e, c.cues);
  // future years and "next year" count for future_year even without a cue word
  if (c.rule.category === 'future_year' && e.futureAt !== null && (!hit || e.futureAt < hit.at)) {
    return { at: e.futureAt, term: e.futureWords[0] ?? String(e.futureYears[0]) };
  }
  // a "$" anywhere is a money question
  if (!hit && c.rule.category === 'price') {
    const at = dollarAt(n);
    if (at !== null) return { at, term: '$' };
  }
  return hit;
}

/** The out of scope rule whose cue comes first in the question (rule order breaks ties), or null. */
export function detectRefusal(n: Normalized, e: Entities, ctx: AskContext, lex: Lexicon): Refusal | null {
  let best: { rule: Rule; at: number; term: string } | null = null;
  for (const c of COMPILED) {
    if (c.unless.some((u) => cueIndex(e.masked, u) >= 0)) continue;
    const hit = firstHit(n, e, c);
    if (hit && (!best || hit.at < best.at)) best = { rule: c.rule, ...hit };
  }
  if (!best) return null;
  const s = slots(e, ctx, lex, best.term);
  return { category: best.rule.category, reason: best.rule.reason(s), alternative: best.rule.alternative(s), matched: best.term };
}

/** An imperative request to act ("Add HCP 7F3A2C to my plan", "Can you email this"): its verb and kind. */
function actionOf(m: readonly string[]): { at: number; kind: ActionKind } | null {
  let i = 0;
  while (i < m.length && POLITE.has(m[i]!)) i++;
  const verb = m[i];
  const kind = verb ? ACTION_VERBS[verb] : undefined;
  if (!verb || !kind) return null;
  // "call plan for Ohio" is a noun; asking about weights ("change the weights") is a what-if question
  if (verb === 'call' && !CALL_OBJECTS.has(m[i + 1] ?? '')) return null;
  const aboutWeights = m.some((t) => WEIGHT_WORDS.has(t));
  if (aboutWeights && !['approve', 'send', 'submit', 'apply', 'publish', 'deploy', 'save'].includes(verb)) return null;
  return { at: i, kind };
}

/**
 * Questions Ask answers with help rather than a refusal (SPEC 5): off topic, data the app does not have, and
 * requests to act. Checked after the refusal rules, so "send me their NPIs" is still an identity refusal.
 */
export function detectUnsupported(n: Normalized, e: Entities, ctx: AskContext, lex: Lexicon): Unsupported | null {
  const offTopic = earliest(n, e, OFF_TOPIC);
  const noData = offTopic ? null : earliest(n, e, NO_DATA);
  const action = offTopic || noData ? null : actionOf(e.masked);
  if (!offTopic && !noData && !action) return null;
  const s = slots(e, ctx, lex, '');
  const missing = `Which high value HCPs are we missing${s.geoIn}?`;
  const newWriters = `Who started writing ${s.brand}${s.geoIn}?`;
  const share = `Is ${s.brand} gaining or losing share${s.geoIn}?`;
  const lost = `Where did the ${s.brand} prescribers we lost${s.geoIn} go?`;
  const explain = s.pid ? `Why does HCP ${s.pid} have the score it has?` : null;
  const whatIf = `What if we weight ${s.factorPhrase ?? 'GLP-1 growth'} more heavily?`;
  const ask = (reason: UnsupportedReason, message: string, suggestions: (string | null)[], matched: string): Unsupported => ({
    reason,
    message,
    suggestions: [...new Set(suggestions.filter((x): x is string => !!x))].slice(0, 3),
    matched,
  });
  if (offTopic) {
    return ask('off_topic', `That is outside what Ask covers. Ask answers questions about GLP-1 prescribing in Medicare Part D from ${s.first} to ${s.latest} with nine tested analyses, such as these.`, [share, newWriters, missing], offTopic.term);
  }
  if (noData) {
    return ask(
      'no_data',
      `Ask has no rep activity, call or CRM data: it reads public Medicare Part D claims by prescriber, ${s.first} to ${s.latest}. It can show which HCPs to prioritize and why, for example with these questions.`,
      [missing, explain ?? newWriters, lost],
      noData.term,
    );
  }
  const a = action!;
  const term = rawTerm(n, e, a.at, 1);
  switch (a.kind) {
    case 'change':
      return ask('action', ACTION_MESSAGE.change, [whatIf, explain ?? missing, missing], term);
    case 'send':
      return ask('action', ACTION_MESSAGE.send, [share, missing, newWriters], term);
    case 'schedule':
      return ask('action', ACTION_MESSAGE.schedule, [missing, explain ?? newWriters, newWriters], term);
    case 'export':
      return ask('action', ACTION_MESSAGE.export, [share, missing, lost], term);
  }
}
