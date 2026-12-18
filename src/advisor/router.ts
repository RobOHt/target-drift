/**
 * Ask, step 4: route a question to one tested skill, deterministically.
 *
 *   normalize -> entities -> refusal rules -> help rules -> intent scores -> slot rules -> SkillCall
 *
 * Refusals are the data limits of SPEC 5 (the first cue in the question picks the category); the help rules
 * catch off topic questions, data the app does not have and requests to act (refusals.ts). Relative years
 * count from the year selected in the app (entities.ts).
 *
 * Intent scores come from the cue table below: for each skill, groups of synonymous phrases, each group
 * worth a fixed number of points and counted at most once, plus a few entity bonuses (a pid points to a score
 * explanation, a list year to drift). The highest score wins when it reaches THRESHOLD; ties go to the
 * skill listed first in PRIORITY (the more specific skill). Below the threshold the answer is help with
 * suggestions built from the question's own entities, never a guess.
 *
 * Slot rules then fill the parameters, with the question winning over the context (brand picker, year picker,
 * territory) and the context winning over defaults. Missing required slots (a pid for explain_score, a factor
 * for what_if) also give help, asking for exactly that slot. The result is canonical (params.ts), so
 * paraphrases give the same call, and the trace records why: matched cues, entities and notes.
 */
import type { AskContext, DataMeta, SkillCall, SkillName } from '../engine/types';
import { compileCue, cueMatches, cueWords, type Cue } from './cues';
import { buildLexicon, extractEntities, type Entities, type Lexicon } from './entities';
import { normalize, type Normalized } from './normalize';
import { canonicalParams, weightsKey, type ParamValue } from './params';
import { CONSTANTS } from './quote';
import { detectRefusal, detectUnsupported, REFUSAL_CUE_TEXTS, type Refusal } from './refusals';

// ---------- the cue table ----------

interface CueGroup {
  w: number;
  any: string[];
}

/**
 * Intent cues. Phrases use the cue language of cues.ts and are matched on masked tokens, so placeholders
 * such as <product> or <state> stand for any product or state. Weights: 6 a phrase that names the intent,
 * 4 to 5 a strong signal, 2 to 3 supporting words, 1 weak hints that only break near ties.
 */
export const INTENT_CUES: Record<SkillName, CueGroup[]> = {
  share_trend: [
    { w: 5, any: ['gaining or losing', 'losing or gaining', 'share trend', 'share trends', 'share over time', 'share by year', 'trend in share', 'share trending', 'share history', 'share since', 'share change', 'change in share', 'share from <year>'] },
    { w: 4, any: ['gaining|losing|lost|gained|lose|gain|growing|shrinking|grew|declining|eroding|bleeding|leaking|ceding share', 'share gain|gains|loss|losses|rising|falling|dropping|growing|shrinking|declining|fell|rose|dropped|grew|eroding|erosion', 'share of glp1|class|market|claims|category|the class|the market|the category', 'market share', 'share in <state>|<region>', 'our share', '<product> share', 'share of <product>', 'share for <product>'] },
    { w: 3, any: ['trend', 'trending', 'trends', 'trajectory', 'over time', 'momentum', 'yoy', 'year over year', 'by year', 'each year', 'every year', 'since <year>', 'from <year> to <year>', 'between <year> and <year>'] },
    { w: 4, any: ['how is|are <product>|we|our ... doing|performing|trending|going', 'how did|has|have <product>|we ... do|done|perform|performed|trend|trended', 'performance of', 'how is <product>', '^ is|are <product>|we growing|declining|shrinking|gaining|losing|falling|rising', 'what changed|happened ... <product>', 'what is new|happening ... <product>', 'what is going on ... <product>'] },
    { w: 2, any: ['share'] },
    { w: 1, any: ['gaining', 'losing', 'growing', 'declining', 'grew', 'fell', 'dropped', 'rose', 'up or down', 'down'] },
  ],
  lost_to: [
    { w: 6, any: ['where did ... go', 'where ... went', 'where are ... going', 'where have ... gone', 'where is ... going', 'who are we losing', 'who is ... losing to', 'who did|do|does ... lose|losing ... to', 'to whom', 'who took', 'who is taking', 'who is stealing', 'what did ... switch to', 'what are ... switching to', 'who are ... switching to', 'where are ... switching', 'where did ... switch', 'which competitor|competitors|brand|brands|product|products ... gained|gaining|won|winning|took|taking|benefited|picked'] },
    { w: 5, any: ['lost to', 'losing to', 'lose to', 'loses to', 'losing share to', 'lost share to', 'lose share to', 'losing prescribers to', 'losing hcps to', 'losing writers to', 'losing ground to', 'switched to', 'switching to', 'switch to', 'switched away', 'switching away', 'switch away', 'moved to', 'moving to', 'went to', 'gone to', 'defected', 'defecting', 'taking our', 'taking share from', 'took share from', 'stealing', 'eating into', 'picked up our', 'losing|lost|lose|loses|bleeding|bleed|bled|leaking|leak|leaked ... to <product>'] },
    { w: 5, any: ['writing|prescribing|using|write|prescribe|use|writes|prescribes|uses|wrote|prescribed|used ... instead', 'instead of <product>', 'in place of <product>'] },
    { w: 4, any: ['which competitor', 'which competitors', 'what competitor', 'what competitors', 'who gained', 'who is winning', 'who won', 'who benefited', 'who picked up', 'which brand gained', 'which brands gained', 'losing|bleeding|leaking|shedding prescribers|hcps|writers|doctors|physicians|mds', 'cut|cutting|cuts back on <product>', 'wrote|writing|prescribed|prescribing less <product>'] },
    { w: 3, any: ['prescribers|hcps|writers|doctors|physicians we lost', 'lost prescribers|hcps|writers|doctors|physicians', 'declining prescribers|hcps|writers', 'decliners', 'who dropped', 'who stopped writing|prescribing', 'stopped writing|prescribing', 'dropped <product>', 'switch outs', 'switchers', 'left <product>', 'left us', 'leaving <product>|us', 'cut|cutting|cuts back', 'wrote|writing|prescribed|prescribing less', 'lapsed'] },
    { w: 2, any: ['competitor', 'competitors', 'competition', 'competing', 'switch', 'switched', 'switching'] },
    { w: 1, any: ['lost', 'losing', 'go', 'went', 'gone'] },
  ],
  geo_slippage: [
    { w: 6, any: ['which|what states|state|regions|region', 'which|what <region> states|state', 'in which states|state|region|regions', 'states|state slipped|slipping|slip|declined|declining|dropped|fell|lost|losing|worst', 'states|state did|do|have|has ... lose|lost|losing|slip|slipped|decline|declined', 'state by state', 'by state', 'worst states', 'states where', 'states that|with ... lost|losing|slipped|slipping|declined|declining|dropped|fell', 'where ... losing|lost|lose|slipping|slipped|declining|declined|dropping|dropped|falling|fell ... share|ground'] },
    { w: 4, any: ['slipped', 'slipping', 'slip', 'slippage', 'slid', 'sliding', 'weakest', 'weakening'] },
    { w: 3, any: ['states', 'geography', 'geographic', 'geographies', 'regional', 'regionally', 'map', 'territories', 'by region', 'where'] },
    { w: 3, any: ['why ... <state>', '<state> ... why', 'what happened in <state>', 'what is happening in <state>'] },
    { w: 2, any: ['why', 'what happened', 'what drove', 'drivers', 'reasons', 'cause', 'causes', 'explain the drop|decline|loss'] },
    { w: 2, any: ['worst', 'declined most', 'fell most', 'biggest drop', 'biggest decline', 'biggest loss', 'lost the most', 'most share'] },
  ],
  explain_score: [
    { w: 6, any: ['explain the|its|this|their|his|her score', 'explain score', 'explain the opportunity score', 'score breakdown', 'break down the|its|this score', 'breakdown of the|its|this score', 'why does ... have ... score', 'why does ... score', 'why is ... score', 'why is ... scored', 'what drives ... score', 'drivers of ... score', 'how was ... scored', 'how is ... scored', 'how did ... score', 'why ... ranked', 'why is ... rank', 'why ... tier', 'why is <pid>', 'why does <pid>', 'explain <pid>', 'explain hcp <pid>', 'tell me about <pid>', 'tell me about hcp <pid>', 'what about <pid>', 'what about hcp <pid>', 'score of <pid>', 'score for <pid>', 'score of hcp <pid>', 'score for hcp <pid>', '<pid> score', 'about hcp <pid>'] },
    { w: 5, any: ['<pid>'] },
    { w: 4, any: ['explain', 'breakdown', 'break down', 'decompose', 'what makes up', 'components'] },
    { w: 3, any: ['score', 'scored', 'scoring', 'scores', 'rank', 'ranked', 'ranking', 'tier', 'priority', 'prioritized'] },
    { w: 1, any: ['why'] },
  ],
  what_if: [
    { w: 6, any: ['what if', 'what happens if', 'what would happen if', 'what would change if', 'what changes if', 'suppose', 'imagine', 'scenario', 'simulate', 'reweight', 'reweighted', 'reweighting', 'upweight', 'downweight', 'deemphasize', 'rebalance the weights|score', 'if we|you|i double|halve|triple|reweight|upweight|downweight'] },
    { w: 5, any: ['weight', 'weights', 'weighting', 'weighted', 'more heavily', 'less heavily', 'more weight', 'less weight', 'heavier weight', 'count|counts|counted more|less', 'count|counts|counted for more|less', 'matter|matters|mattered more|less', 'more important', 'less important', 'emphasize', 'emphasise', 'care more|less about', 'focus more|less on', 'prioritize ... over', 'gave more|less', 'give more|less'] },
    { w: 2, any: ['double', 'doubled', 'doubling', 'halve', 'halved', 'tier changes', 'change tier', 'change tiers', 'move tiers', 'moves tiers', 'who moves', 'tiers change', 'tier movement'] },
  ],
  new_writers: [
    { w: 6, any: ['new writers', 'new writer', 'new prescribers', 'new prescriber', 'new hcps', 'new hcp', 'new doctors', 'new physicians', 'started writing', 'start writing', 'starting to write', 'started prescribing', 'start prescribing', 'starting to prescribe', 'began writing', 'began prescribing', 'begun writing', 'begun prescribing', 'begin writing', 'begin prescribing', 'first time writers|prescribers|writing|prescribing', 'first time <product>', 'newly writing|prescribing', 'new to <product>', 'new <product> writers|prescribers|hcps', 'new adopters', 'early adopters', 'adopted <product>', 'adopting <product>', 'who adopted', 'just started', 'picked up <product>', 'trying <product>', 'tried <product>', 'first wrote', 'first prescribed', 'for the first time', 'started|starting|start|starts|began|begun|begin on <product>', 'starting|initiating <product>'] },
    { w: 3, any: ['started', 'began', 'begun', 'adopt', 'adopted', 'adopters', 'adoption', 'newly', 'first time'] },
    { w: 2, any: ['new'] },
  ],
  missed: [
    { w: 6, any: ['are we missing', 'we are missing', 'am i missing', 'did we miss', 'missing from', 'not on our|the|my list', 'not on our|the|my target list', 'not in our|the|my list', 'outside|beyond ... list|lists', 'off our|the list', 'left off', 'should be on', 'should we add', 'should i add', 'not targeting', 'not targeted', 'not covering', 'not calling on', 'overlooked', 'overlooking', 'blind spot', 'blind spots', 'gaps in our|the list', 'gap in our|the list', 'missed', 'missing', 'untargeted', 'whitespace', 'white space', 'not on our radar', 'are we ignoring'] },
    { w: 3, any: ['high value', 'high potential', 'tier a', 'top tier', 'best hcps', 'top hcps', 'top prescribers', 'valuable', 'high scoring', 'highest scoring', 'top scoring', 'most valuable', 'biggest opportunities', 'best opportunities'] },
    { w: 2, any: ['add to', 'should add', 'not on', 'opportunity', 'opportunities'] },
  ],
  concentration: [
    { w: 6, any: ['concentrated', 'concentration', 'pareto', '80 20', 'long tail', 'spread out', 'how spread', 'dispersed', 'fragmented', 'decile breakdown', 'decile table', 'decile distribution', 'by decile', 'volume deciles', 'how many hcps|prescribers|writers|doctors write|account|drive|make', 'few prescribers|hcps|writers', 'handful of', 'top 1|5|10|20 percent', 'half of ... claims|volume|prescribing|business', 'half our|the ... claims|volume', 'come|comes from the top', 'account|accounts for', 'distribution of ... claims|volume|prescribing', 'volume distribution', 'gini', 'skewed', 'depend|depends on', 'reliant on', 'rely on'] },
    { w: 3, any: ['deciles', 'decile', 'distribution', 'tail', 'percent of claims|volume|prescribing', 'percent of prescribers|writers|hcps|doctors', 'how many'] },
  ],
  drift: [
    { w: 6, any: ['stale', 'staleness', 'drift', 'drifted', 'drifting', 'out of date', 'outdated', 'still valid|good|accurate|relevant|current|right|useful|work|works|hold|holds', 'how old', 'go|goes|gone|going stale', 'retention', 'retain', 'retained', 'still on', 'still in', 'still top', 'still writing', 'still the top', 'fell out', 'falls out', 'fallen out', 'dropped out', 'drop out', 'churn', 'churned', 'decay', 'decayed', 'aged', 'aging', 'refresh', 'refreshed', 'rebuild', 'rebuilt', 'hold up', 'holds up', 'held up', 'how much has ... changed', 'how many ... still'] },
    { w: 4, any: ['target list', 'our list', 'the list', 'my list', 'decile list', 'call list', 'static list', 'list', 'lists', 'targets', 'targeting list'] },
  ],
};

/** Ties go to the earlier skill: the more specific one. */
export const PRIORITY: readonly SkillName[] = ['explain_score', 'what_if', 'missed', 'drift', 'new_writers', 'lost_to', 'geo_slippage', 'concentration', 'share_trend'];

/** Below this score the router asks instead of guessing. One strong phrase (6) or two supporting cues pass. */
export const THRESHOLD = 4;

/** Questions about Ask itself. */
const CAPABILITY_CUES = ['help', 'what can you do', 'what can i ask', 'what do you do', 'how does this work', 'what questions', 'example questions', 'examples', 'hi', 'hello', 'hey', 'menu', 'options', 'what can you answer', 'what can you tell me', 'who are you', 'what are you', 'how do i use', 'get started'].map(compileCue);

const COMPILED: Record<SkillName, { w: number; cues: Cue[] }[]> = Object.fromEntries(
  Object.entries(INTENT_CUES).map(([skill, groups]) => [skill, groups.map((g) => ({ w: g.w, cues: g.any.map(compileCue) }))]),
) as Record<SkillName, { w: number; cues: Cue[] }[]>;

export interface IntentScore {
  skill: SkillName;
  score: number;
  /** the cue phrases that matched, one per group, plus bonuses */
  cues: string[];
}

/** Score every skill on the masked tokens; sorted best first, ties in PRIORITY order. */
export function scoreIntents(e: Entities): IntentScore[] {
  const m = e.masked;
  const scores: IntentScore[] = PRIORITY.map((skill) => {
    let score = 0;
    const cues: string[] = [];
    for (const g of COMPILED[skill]) {
      const hit = g.cues.find((c) => cueMatches(m, c));
      if (hit) {
        score += g.w;
        cues.push(`${hit.text} (+${g.w})`);
      }
    }
    // entity bonuses
    const bonus = (w: number, why: string) => {
      score += w;
      cues.push(`${why} (+${w})`);
    };
    const listYear = e.years.some((y) => y.role === 'list');
    if ((skill === 'drift' || skill === 'missed') && listYear) bonus(2, 'list year');
    if (skill === 'drift' && e.minDecile) bonus(1, 'decile cut');
    if (skill === 'what_if' && score >= 5 && e.factors.length) bonus(2, 'factor named');
    return { skill, score, cues };
  });
  return scores.sort((a, b) => b.score - a.score || PRIORITY.indexOf(a.skill) - PRIORITY.indexOf(b.skill));
}

// ---------- routing ----------

/**
 * Why a question got help: nothing typed, a question about Ask, no skill above the threshold, a missing slot,
 * or (SPEC 5, help rather than a refusal) off topic, data the app does not have, or a request to act.
 */
export type HelpReason = 'empty' | 'capabilities' | 'low_confidence' | 'missing_pid' | 'missing_factor' | 'list_year' | 'off_topic' | 'no_data' | 'action';

export interface RouteHelp {
  reason: HelpReason;
  /** the skill the question was closest to, when there is one */
  skill?: SkillName;
  message: string;
  /** up to three questions that route to a skill; "{pid}" is filled by ask() with a real pid */
  suggestions: string[];
}

export interface RouteTrace {
  normalized: string;
  fixes: { from: string; to: string }[];
  entities: Entities;
  scores: IntentScore[];
}

export type Route =
  | { kind: 'answer'; call: SkillCall; trace: RouteTrace }
  | { kind: 'refusal'; refusal: Refusal; trace: RouteTrace }
  | { kind: 'help'; help: RouteHelp; trace: RouteTrace };

const vocabularyCache = new WeakMap<DataMeta, Set<string>>();

/** Words the router knows; they are never fuzzy-corrected into a product or state. */
export function vocabulary(meta: DataMeta): Set<string> {
  const cached = vocabularyCache.get(meta);
  if (cached) return cached;
  const lex = buildLexicon(meta);
  const texts = [...Object.values(INTENT_CUES).flatMap((gs) => gs.flatMap((g) => g.any)), ...REFUSAL_CUE_TEXTS];
  const words = new Set<string>([...cueWords(texts), ...lex.words]);
  vocabularyCache.set(meta, words);
  return words;
}

/**
 * Normalize and extract entities with the router's vocabulary (exported for tests and the eval). `anchorYear`
 * is the year selected in the app, which relative years count from; without it, the latest data year.
 */
export function understand(question: string, meta: DataMeta, anchorYear?: number): { n: Normalized; e: Entities; lex: Lexicon } {
  const lex = buildLexicon(meta);
  const known = vocabulary(meta);
  const n = normalize(question, known);
  const e = extractEntities(n, lex, known, anchorYear);
  return { n, e, lex };
}

/** Route a question. Pure and deterministic: the same question and context give the same route. */
export function route(question: string, ctx: AskContext, meta: DataMeta): Route {
  const { n, e, lex } = understand(question, meta, ctx.scope.year);
  const trace: RouteTrace = { normalized: n.text, fixes: n.fixes, entities: e, scores: [] };
  const brand = lex.productName(e.products.find((p) => p.role === 'brand')?.id ?? ctx.scope.brand);
  const stateName = e.states[0] ? lex.stateName(e.states[0].code) : ctx.scope.state ? lex.stateName(ctx.scope.state) : undefined;

  if (n.tokens.length === 0) {
    return { kind: 'help', trace, help: { reason: 'empty', message: 'Type a question about GLP-1 prescribing, or pick one of these.', suggestions: generalSuggestions(brand, stateName, lex) } };
  }

  const refusal = detectRefusal(n, e, ctx, lex);
  if (refusal) return { kind: 'refusal', refusal, trace };

  // off topic, data the app does not have, requests to act: help with the closest questions (SPEC 5)
  const unsupported = detectUnsupported(n, e, ctx, lex);
  if (unsupported) return { kind: 'help', trace, help: { reason: unsupported.reason, message: unsupported.message, suggestions: unsupported.suggestions } };

  trace.scores = scoreIntents(e);
  const top = trace.scores[0]!;

  if (top.score < THRESHOLD) {
    const capability = CAPABILITY_CUES.some((c) => cueMatches(e.masked, c));
    if (capability) {
      return {
        kind: 'help',
        trace,
        help: {
          reason: 'capabilities',
          message:
            'Ask answers nine kinds of question with tested analyses on Medicare Part D data: share trends, where lost prescribers went, states that slipped, score explanations, what-if weights, new writers, missed high value HCPs, concentration, and target list drift. Every answer shows its SQL.',
          suggestions: generalSuggestions(brand, stateName, lex),
        },
      };
    }
    const near = trace.scores.filter((s) => s.score > 0).slice(0, 2).map((s) => s.skill);
    return {
      kind: 'help',
      trace,
      help: {
        reason: 'low_confidence',
        ...(near[0] ? { skill: near[0] } : {}),
        message: near.length
          ? 'I am not sure which analysis you mean, and Ask does not guess. The closest ones are below; pick one or rephrase.'
          : 'I could not match that to one of the analyses Ask runs, and Ask does not guess. Try one of these.',
        suggestions: dedupe([...near.map((s) => exampleFor(s, brand, stateName, lex, e)), ...generalSuggestions(brand, stateName, lex)]).slice(0, 3),
      },
    };
  }

  const built = buildCall(top.skill, e, ctx, lex);
  if ('help' in built) return { kind: 'help', trace, help: built.help };
  return { kind: 'answer', call: built.call, trace };
}

// ---------- slot rules ----------

type Raw = Record<string, ParamValue | undefined>;

function dedupe(xs: string[]): string[] {
  return [...new Set(xs)];
}

/** Territory: the question's state, region or "national" wins; otherwise the context territory. */
function territory(e: Entities, ctx: AskContext, lex: Lexicon, notes: string[], opts: { city: boolean; contextState: boolean }): Raw {
  if (e.states.length) {
    if (e.states.length > 1) {
      notes.push(`Several states were named; this uses ${lex.stateName(e.states[0]!.code)}. Ask about one state at a time.`);
    }
    return { state: e.states[0]!.code };
  }
  if (e.regions.length) return { region: e.regions[0]!.name };
  if (e.national) return {};
  const s = ctx.scope;
  if (s.state && opts.contextState) {
    if (s.city && !opts.city) notes.push(`CMS totals stop at the state level, so this uses ${lex.stateName(s.state)} rather than ${s.city}.`);
    return opts.city && s.city ? { state: s.state, city: s.city } : { state: s.state };
  }
  if (s.region) return { region: s.region };
  return {};
}

function specialty(e: Entities, ctx: AskContext): Raw {
  const g = e.specialties[0]?.group ?? ctx.scope.specialtyGroup;
  return g ? { specialty: g } : {};
}

interface Years {
  year: number;
  /** explicit start of a range ("since 2021") */
  since?: number;
  /** a year the question gave as the list year, or the earlier of two plain years */
  base?: number;
  /** true when the analysis year came from the question */
  explicit: boolean;
}

/**
 * Analysis year: an "until" year, else the latest plain year, else the context year (the year selected in the
 * app, which a period such as "this quarter" also means, SPEC 5).
 */
function years(e: Entities, ctx: AskContext, lex: Lexicon, notes: string[]): Years {
  const of = (role: string) => e.years.filter((y) => y.role === role).map((y) => y.value);
  const until = of('until');
  const plain = of('plain');
  const since = of('since');
  const list = of('list');
  for (const y of e.earlyYears) notes.push(`The data starts in ${lex.firstYear}, so ${y} is not available.`);
  let year = ctx.scope.year;
  let explicit = false;
  if (until.length) {
    year = Math.max(...until);
    explicit = true;
  } else if (plain.length) {
    year = Math.max(...plain);
    explicit = true;
  } else if (e.period) {
    explicit = true;
  }
  const out: Years = { year, explicit };
  if (since.length) out.since = Math.min(...since);
  else if (e.earlyYears.length) out.since = lex.firstYear;
  if (list.length) out.base = Math.min(...list);
  else if (plain.length >= 2) out.base = Math.min(...plain);
  return out;
}

/** Skills that compare year Y with Y - 1 need Y after the first data year. */
function comparableYear(y: number, lex: Lexicon, notes: string[]): number {
  if (y > lex.firstYear) return y;
  notes.push(`${lex.firstYear} is the first year of data, so this compares ${lex.firstYear + 1} with ${lex.firstYear}.`);
  return lex.firstYear + 1;
}

function competitor(e: Entities, brand: number): Raw {
  const c = e.products.find((p) => p.role === 'competitor' && p.id !== brand);
  return c ? { vs: c.id } : {};
}

/** Skills whose answer compares year Y with Y - 1 (a share trend reads its direction on the last year). */
const COMPARES_PRIOR: readonly SkillName[] = ['share_trend', 'lost_to', 'geo_slippage', 'explain_score', 'what_if', 'new_writers'];

/**
 * The note for a period finer than a year (SPEC 5): "Public data is annual, so this uses 2022 against 2021.",
 * naming the latest public year when the analysis year is not the latest.
 */
function periodNote(skill: SkillName, params: Raw, lex: Lexicon): string {
  const year = typeof params.year === 'number' ? params.year : lex.latestYear;
  const oneYear = skill === 'share_trend' && params.from === year;
  const against = COMPARES_PRIOR.includes(skill) && !oneYear && year > lex.firstYear ? ` against ${year - 1}` : '';
  const latest = year === lex.latestYear ? '' : ` The latest public year is ${lex.latestYear}.`;
  return `Public data is annual, so this uses ${year}${against}.${latest}`;
}

type Built = { call: SkillCall } | { help: RouteHelp };

/** Fill a skill's parameters (see catalog.ts for the list per skill). */
export function buildCall(skill: SkillName, e: Entities, ctx: AskContext, lex: Lexicon): Built {
  const notes = [...e.notes];
  const brand = e.products.find((p) => p.role === 'brand')?.id ?? ctx.scope.brand;
  const brandName = lex.productName(brand);
  const y = years(e, ctx, lex, notes);
  const weights = weightsKey(ctx.weights);
  const hcpGeo = () => territory(e, ctx, lex, notes, { city: true, contextState: true });
  const done = (params: Raw): Built => {
    if (e.period) notes.push(periodNote(skill, params, lex));
    return { call: { skill, params: canonicalParams(params), notes: dedupe(notes) } };
  };
  const ignoreSince = () => {
    if (y.since !== undefined && !e.years.some((m) => m.role === 'since' && m.relative)) {
      notes.push(`This analysis compares one year with the year before, so "since ${y.since}" is not used.`);
    }
  };

  switch (skill) {
    case 'share_trend': {
      const year = y.explicit ? y.year : ctx.scope.year;
      let from = y.since ?? (y.base !== undefined && y.base < year ? y.base : lex.firstYear);
      if (from >= year) from = Math.max(lex.firstYear, year - 1);
      return done({ brand, from, year, ...territory(e, ctx, lex, notes, { city: false, contextState: true }), ...competitor(e, brand) });
    }
    case 'lost_to': {
      ignoreSince();
      return done({ brand, year: comparableYear(y.year, lex, notes), ...hcpGeo(), ...specialty(e, ctx), ...competitor(e, brand) });
    }
    case 'geo_slippage': {
      ignoreSince();
      // ranking states needs every state: only a state named in the question narrows it
      const geo: Raw = e.states.length ? { state: e.states[0]!.code } : e.regions.length ? { region: e.regions[0]!.name } : !e.national && ctx.scope.region && !ctx.scope.state ? { region: ctx.scope.region } : {};
      return done({ brand, year: comparableYear(y.year, lex, notes), ...geo });
    }
    case 'explain_score': {
      if (!e.pid) {
        return {
          help: {
            reason: 'missing_pid',
            skill,
            message:
              'Which HCP? A score explanation needs the HCP id (pid), the 6 character code shown in the call plan, for example the one below. Prescriber names and NPIs are not used.',
            suggestions: ['Why does HCP {pid} have the score it has?', `Which high value HCPs are we missing?`, `Who started writing ${brandName}${e.states[0] ? ` in ${lex.stateName(e.states[0].code)}` : ''}?`],
          },
        };
      }
      return done({ pid: e.pid.value, brand, year: comparableYear(y.year, lex, notes), ...hcpGeo(), ...specialty(e, ctx), weights });
    }
    case 'what_if': {
      const f = e.factors[0];
      if (!f) {
        return {
          help: {
            reason: 'missing_factor',
            skill,
            message:
              'Which factor should count more? The score has six: brand volume, share trend, brand share, GLP-1 volume, competitor volume and GLP-1 growth. Name one and Ask doubles its weight, scales the rest to keep the total at 100, and shows who changes tier.',
            suggestions: ['What if we weight GLP-1 growth more heavily?', 'What if competitor volume counted for more?', 'What if brand share mattered less?'],
          },
        };
      }
      if (f.note) notes.push(f.note);
      return done({ factor: f.key, direction: e.direction ?? 'up', brand, year: comparableYear(y.year, lex, notes), ...hcpGeo(), ...specialty(e, ctx), weights });
    }
    case 'new_writers': {
      ignoreSince();
      return done({ brand, year: comparableYear(y.year, lex, notes), ...hcpGeo(), ...specialty(e, ctx) });
    }
    case 'concentration': {
      ignoreSince();
      return done({ brand, year: y.year, ...hcpGeo(), ...specialty(e, ctx) });
    }
    case 'missed':
    case 'drift': {
      let year = y.year;
      let base = y.base ?? y.since;
      // one plain year that is earlier than the context year reads as the list year ("our 2022 list is stale")
      if (base === undefined && y.explicit && skill === 'drift' && !e.years.some((m) => m.role === 'until') && year < ctx.scope.year) {
        base = year;
        year = ctx.scope.year;
      }
      if (base === undefined) base = year - 1;
      if (base >= year) {
        if (!y.explicit && base < lex.latestYear) {
          year = lex.latestYear;
          notes.push(`A list built on ${base} is compared with ${year}, the latest year.`);
        } else {
          return {
            help: {
              reason: 'list_year',
              skill,
              message: `A list built on ${base} needs a later year to compare with, and the latest public data is ${lex.latestYear}. Pick an earlier list year.`,
              suggestions: [`How stale is our ${Math.max(lex.firstYear, lex.latestYear - 2)} target list?`, `How stale is our ${lex.latestYear - 1} target list?`, 'Which high value HCPs are we missing?'],
            },
          };
        }
      }
      if (base < lex.firstYear) base = lex.firstYear;
      return done({ brand, year, baseYear: base, minDecile: e.minDecile?.value ?? CONSTANTS.targetMinDecile, ...hcpGeo(), ...specialty(e, ctx), weights });
    }
  }
}

// ---------- suggestions ----------

function exampleFor(skill: SkillName, brand: string, stateName: string | undefined, lex: Lexicon, e: Entities): string {
  const inState = stateName ? ` in ${stateName}` : '';
  switch (skill) {
    case 'share_trend':
      return `Is ${brand} gaining or losing share${inState}?`;
    case 'lost_to':
      return `Where did the ${brand} prescribers we lost go?`;
    case 'geo_slippage':
      return `Which states slipped for ${brand} this year, and why?`;
    case 'explain_score':
      return e.pid ? `Why does HCP ${e.pid.value} have the score it has?` : 'Why does HCP {pid} have the score it has?';
    case 'what_if':
      return 'What if we weight GLP-1 growth more heavily?';
    case 'new_writers':
      return `Who started writing ${brand}${inState}?`;
    case 'missed':
      return `Which high value HCPs are we missing${inState}?`;
    case 'concentration':
      return `How concentrated is ${brand} prescribing${inState}?`;
    case 'drift':
      return `How stale is our ${Math.max(lex.firstYear, lex.latestYear - 2)} target list?`;
  }
}

function generalSuggestions(brand: string, stateName: string | undefined, lex: Lexicon): string[] {
  return [`Is ${brand} gaining or losing share?`, `Who started writing ${brand}${stateName ? ` in ${stateName}` : ''}?`, `How stale is our ${Math.max(lex.firstYear, lex.latestYear - 2)} target list?`];
}
