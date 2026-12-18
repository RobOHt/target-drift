/**
 * The skill catalog: what each skill answers and its parameters. One source for help answers, the suggested
 * questions in the Ask tab, the documentation and the prompt of the offline LLM router (eval/llm-router.ts).
 */
import type { AskContext, DataMeta, SkillName } from '../engine/types';

export interface ParamDoc {
  name: string;
  type: string;
  doc: string;
}

export interface SkillInfo {
  skill: SkillName;
  title: string;
  /** what the skill answers, in one sentence */
  description: string;
  /** parameters; brand, year and territory default to the context when the question does not name them */
  params: ParamDoc[];
  /** the canonical example; placeholders {brand} {state} {listYear} */
  example: string;
}

const BRAND: ParamDoc = { name: 'brand', type: 'product_id (0..13)', doc: 'the brand; defaults to the brand in the top bar' };
const YEAR: ParamDoc = { name: 'year', type: 'integer 2020..2024', doc: 'analysis year Y, compared with Y - 1; defaults to the context year' };
const STATE: ParamDoc = { name: 'state', type: 'two letter code', doc: 'a US state; defaults to the context territory' };
const REGION: ParamDoc = { name: 'region', type: 'Northeast | Midwest | South | West', doc: 'a Census region' };
const CITY: ParamDoc = { name: 'city', type: 'string', doc: 'only from the context territory' };
const SPECIALTY: ParamDoc = { name: 'specialty', type: 'specialty group', doc: 'Family Practice, Nurse Practitioner, Internal Medicine, Physician Assistant, Endocrinology, Resident or trainee, General Practice, Cardiology, Other' };
const WEIGHTS: ParamDoc = { name: 'weights', type: 'string "25,20,15,20,12,8"', doc: 'the active score weights in factor order brandVolume, brandTrend, brandShare, classVolume, switchOpportunity, classGrowth' };
const VS: ParamDoc = { name: 'vs', type: 'product_id', doc: 'a competitor to compare against' };
const BASE_YEAR: ParamDoc = { name: 'baseYear', type: 'integer 2019..2023', doc: 'the year the target list was built on; defaults to year - 1' };
const MIN_DECILE: ParamDoc = { name: 'minDecile', type: 'integer 1..10', doc: 'the list keeps deciles minDecile to 10; default 6 (writers behind the top half of volume)' };

export const SKILLS: readonly SkillInfo[] = [
  {
    skill: 'share_trend',
    title: 'Share trend',
    description: "The brand's share of GLP-1 claims by year, nationally or in a state or region, from unsuppressed CMS totals.",
    params: [BRAND, { name: 'from', type: 'integer 2019..2023', doc: 'first year of the trend; default 2019' }, YEAR, STATE, REGION, VS],
    example: 'Is {brand} gaining or losing share?',
  },
  {
    skill: 'lost_to',
    title: 'Where lost prescribers went',
    description: 'Prescribers who wrote less of the brand than the year before, and which competitors grew at those same prescribers.',
    params: [BRAND, YEAR, STATE, REGION, CITY, SPECIALTY, VS],
    example: 'Where did the prescribers we lost go?',
  },
  {
    skill: 'geo_slippage',
    title: 'States that slipped',
    description: 'State share change from CMS totals and, for the worst states, how much of the loss came from prescribers who stopped, prescribers who wrote less, and competitor gains.',
    params: [BRAND, YEAR, REGION, { ...STATE, doc: 'explain one named state instead of ranking all' }],
    example: 'Which states slipped this year, and why?',
  },
  {
    skill: 'explain_score',
    title: 'Score explanation',
    description: "One HCP's opportunity score taken apart by factor, and why it ranks where it does.",
    params: [{ name: 'pid', type: '6 character id', doc: 'required; the HCP id shown in the call plan' }, BRAND, YEAR, STATE, REGION, CITY, SPECIALTY, WEIGHTS],
    example: 'Why does HCP {pid} have the score it has?',
  },
  {
    skill: 'what_if',
    title: 'What if',
    description: "Double (or halve) one score factor's weight, scale the others to keep the total at 100, and count the HCPs that change tier.",
    params: [
      { name: 'factor', type: 'brandVolume | brandTrend | brandShare | classVolume | switchOpportunity | classGrowth', doc: 'required; the factor to reweight' },
      { name: 'direction', type: 'up | down', doc: 'up doubles the weight, down halves it; default up' },
      BRAND, YEAR, STATE, REGION, CITY, SPECIALTY, WEIGHTS,
    ],
    example: 'What if we weight GLP-1 growth more heavily?',
  },
  {
    skill: 'new_writers',
    title: 'New writers',
    description: 'Prescribers who wrote the brand this year after none visible the year before (CMS shows only 11 or more claims).',
    params: [BRAND, YEAR, STATE, REGION, CITY, SPECIALTY],
    example: 'Who started writing {brand} in {state}?',
  },
  {
    skill: 'missed',
    title: 'Missed high value HCPs',
    description: "Tier A HCPs this year who are not on last year's decile list.",
    params: [BRAND, YEAR, BASE_YEAR, MIN_DECILE, STATE, REGION, CITY, SPECIALTY, WEIGHTS],
    example: 'Which high value HCPs are we missing?',
  },
  {
    skill: 'concentration',
    title: 'Concentration',
    description: "How few prescribers write most of the brand's claims, by cumulative volume decile.",
    params: [BRAND, YEAR, STATE, REGION, CITY, SPECIALTY],
    example: 'How concentrated is {brand} prescribing?',
  },
  {
    skill: 'drift',
    title: 'Target list drift',
    description: 'How a decile list built in a past year holds up now: kept, fell out, lapsed, volume captured, and who it misses.',
    params: [BRAND, YEAR, BASE_YEAR, MIN_DECILE, STATE, REGION, CITY, SPECIALTY, WEIGHTS],
    example: 'How stale is our {listYear} target list?',
  },
];

export function skillInfo(skill: SkillName): SkillInfo {
  return SKILLS.find((s) => s.skill === skill)!;
}

export interface ExampleSlots {
  brand: string;
  state: string;
  listYear: number;
  pid?: string;
}

/** Fill an example's placeholders. */
export function fillExample(template: string, slots: ExampleSlots): string {
  return template
    .replace('{brand}', slots.brand)
    .replace('{state}', slots.state)
    .replace('{listYear}', String(slots.listYear))
    .replace('{pid}', slots.pid ?? '');
}

/** Slots from the context: the brand in the top bar, the context state or else the state with most HCPs. */
export function contextSlots(ctx: AskContext, meta: DataMeta, pid?: string): ExampleSlots {
  const brand = meta.products.find((p) => p.id === ctx.scope.brand)?.name ?? meta.products[0]!.name;
  const named = ctx.scope.state ? meta.states.find((s) => s.code === ctx.scope.state) : undefined;
  const biggest = [...meta.states].filter((s) => s.region !== 'Other').sort((a, b) => b.hcps - a.hcps || a.code.localeCompare(b.code))[0];
  const state = named?.name ?? biggest?.name ?? 'Ohio';
  const listYear = Math.max(Math.min(...meta.years), ctx.scope.year - 2);
  return pid ? { brand, state, listYear, pid } : { brand, state, listYear };
}

export type Persona = 'Brand' | 'Sales' | 'Analytics' | 'Ops';

/**
 * Suggested questions for the Ask tab, three per persona, filled from the context. Every one routes to a
 * skill (a router test checks this). Pass `pid` (for example the top row of the call plan) to include a score
 * question.
 */
export function suggestedQuestions(ctx: AskContext, meta: DataMeta, pid?: string): Record<Persona, string[]> {
  const s = contextSlots(ctx, meta, pid);
  const f = (t: string) => fillExample(t, s);
  return {
    Brand: [f('Is {brand} gaining or losing share?'), f('Where did the prescribers we lost go?'), f('How concentrated is {brand} prescribing?')],
    Sales: [
      f('Who started writing {brand} in {state}?'),
      f('Which high value HCPs are we missing in {state}?'),
      pid ? f('Why does HCP {pid} have the score it has?') : f('Which states slipped this year, and why?'),
    ],
    Analytics: [f('Which states slipped this year, and why?'), f('What if we weight GLP-1 growth more heavily?'), f('How stale is our {listYear} target list?')],
    Ops: [f('How stale is our {listYear} target list?'), f('Which high value HCPs are we missing?'), f('What if competitor volume counted for more?')],
  };
}
