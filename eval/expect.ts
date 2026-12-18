/**
 * The one mapping between the eval's semantic vocabulary and what Ask produces, used for every question set
 * and both routers.
 *
 * Question files state the right outcome in words a person who never saw the router can write:
 *
 *   context  { brand, year, geo }       brand: a product name (or product_id); geo: "US", a state code or a
 *                                       Census region name. Becomes the AskContext the app would pass: the
 *                                       brand picker, the year picker, a territory, default weights.
 *   expect   { skill, ...fields }       an answer from that skill; only the fields given are checked
 *            { refusal: category }     an out of scope refusal of that category
 *            { help: true }            a help answer (Ask asks instead of guessing)
 *
 * Semantic fields and the canonical param (src/advisor/params.ts) each one is read from:
 *
 *   brand      params.brand (product_id); "context" means the context brand          every skill
 *   geo        params.state, else params.region, else "US"                            every skill
 *   year       params.year (the analysis year; the last year of a share trend)        every skill
 *   baseYear   drift, missed: params.baseYear (the year the list was built)
 *              share_trend: params.from (the first year of the trend)
 *              lost_to, geo_slippage, new_writers, explain_score, what_if: params.year - 1 (these always
 *                compare the analysis year with the year before, so the base year is implied)
 *              concentration: none (one year)
 *   minDecile  drift, missed: params.minDecile
 *   factor     what_if: params.factor (a FactorKey)
 *   direction  what_if: params.direction; "more" is "up" (double the weight), "less" is "down" (halve it)
 *   pid        explain_score: params.pid (upper case)
 *   note       hand set extension, deterministic router only: a phrase that must appear in the answer's
 *              notes (answer.call.notes), such as the note that "this month" uses the latest annual data
 *
 * A field the expected skill has no parameter for is not checked and is listed as unchecked. Answer fields:
 * the kind is answer.kind; the skill answer.call.skill; the params answer.call.params; the refusal category
 * answer.refusal.category. A skill call that cannot run (an unknown pid) comes back as a help answer, and is
 * scored as help.
 *
 * The LLM router (eval/llm-router.ts) answers in the same vocabulary; semanticToRouted() turns its reply into
 * the call the app would run, filling what it left out the way SPEC 5 says (context brand, territory and
 * year; list year = year - 1; deciles 6 to 10; trend from the first data year; double the weight), so both
 * routers are scored by the same checks and their calls named by the same answer id function.
 */
import { answerId } from '../src/advisor/answerId';
import { canonicalParams, FACTOR_ORDER, weightsKey, type Params, type ParamValue } from '../src/advisor/params';
import { DEFAULT_WEIGHTS, type Answer, type AskContext, type DataMeta, type FactorKey, type RefusalCategory, type Scope, type SkillName } from '../src/engine/types';

export const SKILL_NAMES: readonly SkillName[] = ['share_trend', 'lost_to', 'geo_slippage', 'explain_score', 'what_if', 'new_writers', 'missed', 'concentration', 'drift'];
export const REFUSAL_CATEGORIES: readonly RefusalCategory[] = ['new_rx', 'payer', 'future_year', 'identity', 'patient', 'other_class', 'price', 'unknown'];
export const FACTOR_KEYS: readonly FactorKey[] = FACTOR_ORDER;
export const REGIONS = ['Northeast', 'Midwest', 'South', 'West'] as const;
export const SEMANTIC_FIELDS = ['brand', 'geo', 'year', 'baseYear', 'minDecile', 'factor', 'direction', 'pid'] as const;
export type SemanticField = (typeof SEMANTIC_FIELDS)[number];

export interface ContextSpec {
  brand: string | number;
  year: number;
  geo: string;
}

export interface AnswerExpect {
  skill: SkillName;
  brand?: string;
  geo?: string;
  year?: number;
  baseYear?: number;
  minDecile?: number;
  factor?: FactorKey;
  direction?: 'more' | 'less';
  pid?: string;
  /** hand set extension (see above) */
  note?: string;
}

export type Expect = AnswerExpect | { refusal: RefusalCategory } | { help: true };

// ---------- expectations a later SPEC decision superseded ----------

/** The SPEC 5 decisions of 2026-12-18 (docs/SPEC.md, section 5), quoted for the report. */
const TIME_WORDS = 'SPEC 5, time words (2026-12-18): "this month", "this week" and "this quarter" are answered with the selected year\'s annual data.';
const NOT_A_REFUSAL = 'SPEC 5 (2026-12-18): requests to act get a help answer, refusals are kept for the data limits SPEC 5 lists, and the unknown category is not used; an off topic question is no data limit, so it gets help too.';

/**
 * Items whose written expectation follows SPEC 5 as it was when the file was written, and that a SPEC decision
 * made later changed. The question files are never edited (the blind set is the reference, the hand set the
 * regression set); the eval scores these items against the current SPEC and the report also shows every
 * figure as written. The blind set's other readings (relative years from the picker year, help for requests
 * to act) are what SPEC 5 adopted, so they need no entry.
 */
export const SUPERSEDED: Readonly<Record<string, { expect: Expect; why: string }>> = {
  'hand:st-12': { expect: { skill: 'share_trend', brand: 'Trulicity', geo: 'US', year: 2022, note: 'Public data is annual' }, why: TIME_WORDS },
  'hand:nw-06': { expect: { skill: 'new_writers', brand: 'Ozempic', geo: 'Midwest', year: 2023, note: 'Public data is annual' }, why: TIME_WORDS },
  'hand:rf-unk-1': { expect: { help: true }, why: NOT_A_REFUSAL },
  'hand:rf-unk-2': { expect: { help: true }, why: NOT_A_REFUSAL },
  'blind:b008': { expect: { skill: 'share_trend', brand: 'Mounjaro', year: 2023 }, why: TIME_WORDS },
  'blind:b014': { expect: { skill: 'lost_to', brand: 'context', geo: 'OH', year: 2023 }, why: TIME_WORDS },
  'blind:b047': { expect: { skill: 'new_writers', brand: 'Mounjaro', geo: 'IN', year: 2022 }, why: TIME_WORDS },
};

/** The expectation under the current SPEC: the superseding one, else the one written in the file. */
export function currentExpect(key: string, written: Expect): Expect {
  return SUPERSEDED[key]?.expect ?? written;
}

export type ExpectKind = 'answer' | 'refusal' | 'help';

export function expectKind(e: Expect): ExpectKind {
  return 'skill' in e ? 'answer' : 'refusal' in e ? 'refusal' : 'help';
}

/** What a router produced, in one shape for both routers. */
export type Routed =
  | { kind: 'answer'; skill: SkillName; params: Params; notes: string[] }
  | { kind: 'refusal'; category: string }
  | { kind: 'help' }
  | { kind: 'error'; message: string };

// ---------- products, places, contexts ----------

/** product_id for a product name (case-insensitive, CMS brand strings accepted), or a product_id; else null. */
export function productId(name: string | number, meta: DataMeta): number | null {
  if (typeof name === 'number') return meta.products.some((p) => p.id === name) ? name : null;
  const n = name.trim().toLowerCase();
  const p = meta.products.find((x) => x.name.toLowerCase() === n) ?? meta.products.find((x) => x.brands.some((b) => b.toLowerCase() === n));
  return p ? p.id : null;
}

export function productName(id: unknown, meta: DataMeta): string {
  return meta.products.find((p) => p.id === id)?.name ?? String(id);
}

/** "US", a state code or a region name, from what a question file or a model wrote; null when unknown. */
export function normalizeGeo(geo: unknown, meta: DataMeta): string | null {
  if (typeof geo !== 'string') return null;
  const g = geo.trim();
  const low = g.toLowerCase().replace(/\./g, '');
  if (['us', 'usa', 'national', 'nationally', 'nationwide', 'united states', 'all states', 'none', ''].includes(low)) return 'US';
  const region = REGIONS.find((r) => r.toLowerCase() === low);
  if (region) return region;
  const states = meta.states.filter((s) => s.code !== 'XX' && s.code !== 'ZZ');
  const byCode = states.find((s) => s.code === g.toUpperCase());
  if (byCode) return byCode.code;
  const byName = states.find((s) => s.name.toLowerCase() === low);
  return byName ? byName.code : null;
}

/** The territory a call covers: its state, else its region, else "US". */
export function geoOfParams(p: Params): string {
  if (typeof p.state === 'string') return p.state;
  if (typeof p.region === 'string') return p.region;
  return 'US';
}

/** The AskContext the app would pass for a question file's context (default weights). Throws on bad input. */
export function toAskContext(c: ContextSpec, meta: DataMeta): AskContext {
  const brand = productId(c.brand, meta);
  if (brand === null) throw new Error(`unknown context brand ${JSON.stringify(c.brand)}`);
  if (!Number.isInteger(c.year) || !meta.years.includes(c.year)) throw new Error(`context year ${String(c.year)} is not a data year`);
  const geo = normalizeGeo(c.geo ?? 'US', meta);
  if (geo === null) throw new Error(`unknown context geo ${JSON.stringify(c.geo)}`);
  const scope: Scope = { brand, year: c.year };
  // as the territory picker does (web/src/lib/territory.ts): a state alone, or a region alone
  if ((REGIONS as readonly string[]).includes(geo)) scope.region = geo;
  else if (geo !== 'US') scope.state = geo;
  return { scope, weights: DEFAULT_WEIGHTS };
}

function contextGeo(ctx: AskContext): Params {
  if (ctx.scope.state) return { state: ctx.scope.state };
  if (ctx.scope.region) return { region: ctx.scope.region };
  return {};
}

// ---------- the field map ----------

const IMPLIED_BASE: readonly SkillName[] = ['lost_to', 'geo_slippage', 'new_writers', 'explain_score', 'what_if'];

interface FieldRule {
  /** where the value comes from, for the report */
  via: string;
  read: (p: Params) => unknown;
}

/** How a semantic field is read from a skill's canonical params; null when the skill has no such parameter. */
export function fieldRule(field: SemanticField, skill: SkillName): FieldRule | null {
  switch (field) {
    case 'brand':
      return { via: 'params.brand', read: (p) => p.brand };
    case 'geo':
      return { via: 'params.state | params.region | US', read: geoOfParams };
    case 'year':
      return { via: 'params.year', read: (p) => p.year };
    case 'baseYear':
      if (skill === 'drift' || skill === 'missed') return { via: 'params.baseYear', read: (p) => p.baseYear };
      if (skill === 'share_trend') return { via: 'params.from', read: (p) => p.from };
      if (IMPLIED_BASE.includes(skill)) return { via: 'params.year - 1', read: (p) => (typeof p.year === 'number' ? p.year - 1 : undefined) };
      return null;
    case 'minDecile':
      return skill === 'drift' || skill === 'missed' ? { via: 'params.minDecile', read: (p) => p.minDecile } : null;
    case 'factor':
      return skill === 'what_if' ? { via: 'params.factor', read: (p) => p.factor } : null;
    case 'direction':
      return skill === 'what_if' ? { via: 'params.direction', read: (p) => (p.direction === 'up' ? 'more' : p.direction === 'down' ? 'less' : p.direction) } : null;
    case 'pid':
      return skill === 'explain_score' ? { via: 'params.pid', read: (p) => p.pid } : null;
  }
}

/** The expected value of a field in param terms ("context" brand resolved, geo normalized). */
function wanted(field: SemanticField, value: unknown, ctx: AskContext, meta: DataMeta): unknown {
  if (field === 'brand') return value === 'context' ? ctx.scope.brand : productId(value as string, meta) ?? `unknown product ${String(value)}`;
  if (field === 'geo') return normalizeGeo(value, meta) ?? `unknown place ${String(value)}`;
  if (field === 'pid' && typeof value === 'string') return value.toUpperCase();
  return value;
}

function same(want: unknown, got: unknown): boolean {
  if (typeof want === 'string' && typeof got === 'string') return want.toLowerCase() === got.toLowerCase();
  return want === got;
}

export interface FieldCheck {
  field: string;
  want: unknown;
  got: unknown;
  ok: boolean;
  via: string;
}

export interface Check {
  pass: boolean;
  /** answer, refusal or help, as expected */
  kindOk: boolean;
  /** the right skill (answers) or category (refusals); help: same as kindOk */
  targetOk: boolean;
  fields: FieldCheck[];
  /** fields given in the expectation that the skill has no parameter for, or that this router cannot produce */
  unchecked: { field: string; why: string }[];
}

/**
 * Score one routed result against an expectation. `withNotes` checks the hand set's `note` field (only the
 * deterministic router produces notes).
 */
export function check(e: Expect, r: Routed, ctx: AskContext, meta: DataMeta, withNotes: boolean): Check {
  const out: Check = { pass: false, kindOk: false, targetOk: false, fields: [], unchecked: [] };
  if ('refusal' in e) {
    out.kindOk = r.kind === 'refusal';
    out.targetOk = r.kind === 'refusal' && r.category === e.refusal;
    out.pass = out.targetOk;
    return out;
  }
  if ('help' in e) {
    out.kindOk = out.targetOk = out.pass = r.kind === 'help';
    return out;
  }
  out.kindOk = r.kind === 'answer';
  out.targetOk = r.kind === 'answer' && r.skill === e.skill;
  for (const field of SEMANTIC_FIELDS) {
    if (e[field] === undefined) continue;
    const rule = fieldRule(field, e.skill);
    if (!rule) {
      out.unchecked.push({ field, why: `${e.skill} has no ${field} parameter` });
      continue;
    }
    const want = wanted(field, e[field], ctx, meta);
    if (r.kind !== 'answer' || r.skill !== e.skill) {
      out.fields.push({ field, want, got: undefined, ok: false, via: rule.via });
      continue;
    }
    const got = rule.read(r.params);
    out.fields.push({ field, want, got, ok: same(want, got), via: rule.via });
  }
  if (e.note !== undefined) {
    if (!withNotes) out.unchecked.push({ field: 'note', why: 'this router produces no notes' });
    else {
      const notes = r.kind === 'answer' ? r.notes : [];
      const hit = notes.find((n) => n.toLowerCase().includes(e.note!.toLowerCase()));
      out.fields.push({ field: 'note', want: e.note, got: hit ?? (notes.length ? notes.join(' | ') : 'no notes'), ok: !!hit, via: 'answer.call.notes' });
    }
  }
  out.pass = out.targetOk && out.fields.every((f) => f.ok);
  return out;
}

// ---------- routed results ----------

export function routedFromAnswer(a: Answer): Routed {
  if (a.kind === 'answer' && a.call) return { kind: 'answer', skill: a.call.skill, params: a.call.params, notes: a.call.notes };
  if (a.kind === 'refusal' && a.refusal) return { kind: 'refusal', category: a.refusal.category };
  return { kind: 'help' };
}

/** The semantic fields a call answers, for reports: the inverse of the field map. */
export function routedSemantic(r: Routed, meta: DataMeta): Record<string, unknown> {
  if (r.kind === 'refusal') return { refusal: r.category };
  if (r.kind === 'help') return { help: true };
  if (r.kind === 'error') return { error: r.message };
  const out: Record<string, unknown> = { skill: r.skill };
  for (const field of SEMANTIC_FIELDS) {
    const rule = fieldRule(field, r.skill);
    if (!rule || rule.via === 'params.year - 1') continue;
    const v = rule.read(r.params);
    if (v === undefined) continue;
    out[field] = field === 'brand' ? productName(v, meta) : v;
  }
  return out;
}

export function describeExpect(e: Expect): string {
  if ('refusal' in e) return `refusal ${e.refusal}`;
  if ('help' in e) return 'help';
  const { skill, ...rest } = e;
  const fields = Object.entries(rest).map(([k, v]) => `${k}=${typeof v === 'string' && k === 'note' ? JSON.stringify(v) : String(v)}`);
  return [skill, ...fields].join(' ');
}

export function describeRouted(r: Routed, meta: DataMeta): string {
  if (r.kind === 'refusal') return `refusal ${r.category}`;
  if (r.kind === 'help') return 'help';
  if (r.kind === 'error') return `error: ${r.message}`;
  const s = routedSemantic(r, meta);
  return Object.entries(s)
    .map(([k, v]) => (k === 'skill' ? String(v) : `${k}=${String(v)}`))
    .join(' ');
}

/** The id the app would show for a routed result (answers: skill, canonical params, data version). */
export function routedId(r: Routed, meta: DataMeta): string {
  if (r.kind === 'answer') return answerId(r.skill, r.params, meta.version);
  if (r.kind === 'refusal') return answerId(`refusal:${r.category}`, {}, meta.version);
  if (r.kind === 'help') return answerId('help', {}, meta.version);
  return 'error';
}

// ---------- the LLM router's replies ----------

/** A reply in the semantic vocabulary, as the model wrote it (unvalidated). */
export type SemanticReply = Record<string, unknown>;

function int(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) return Number(v.trim());
  return undefined;
}

/**
 * The call the app would run for a reply in the semantic vocabulary, with what the reply leaves out filled as
 * SPEC 5 says. A skill without its required input (explain_score without a pid, what_if without a factor)
 * becomes help, as the app would ask for it. Values the app cannot use stay in the params as written, so the
 * checks show them.
 */
export function semanticToRouted(s: SemanticReply, ctx: AskContext, meta: DataMeta): Routed {
  if (s.help === true) return { kind: 'help' };
  if (typeof s.refusal === 'string') {
    return (REFUSAL_CATEGORIES as readonly string[]).includes(s.refusal) ? { kind: 'refusal', category: s.refusal } : { kind: 'error', message: `unknown refusal category ${s.refusal}` };
  }
  if (typeof s.skill !== 'string' || !(SKILL_NAMES as readonly string[]).includes(s.skill)) return { kind: 'error', message: `unknown skill ${String(s.skill)}` };
  const skill = s.skill as SkillName;
  const firstYear = Math.min(...meta.years);
  const brand = s.brand === undefined || s.brand === null || s.brand === 'context' ? ctx.scope.brand : productId(s.brand as string | number, meta) ?? String(s.brand);
  let geo: Params;
  if (s.geo === undefined || s.geo === null) geo = contextGeo(ctx);
  else {
    const g = normalizeGeo(s.geo, meta);
    geo = g === null ? { state: String(s.geo) } : g === 'US' ? {} : (REGIONS as readonly string[]).includes(g) ? { region: g } : { state: g };
  }
  const year = int(s.year) ?? ctx.scope.year;
  const weights = weightsKey(ctx.weights);
  const base = int(s.baseYear);
  const done = (params: Record<string, ParamValue | undefined>): Routed => ({ kind: 'answer', skill, params: canonicalParams(params), notes: [] });
  switch (skill) {
    case 'share_trend':
      return done({ brand, from: base ?? firstYear, year, ...geo });
    case 'lost_to':
    case 'new_writers':
    case 'concentration':
    case 'geo_slippage':
      return done({ brand, year, ...geo });
    case 'explain_score': {
      if (typeof s.pid !== 'string' || !s.pid.trim()) return { kind: 'help' };
      return done({ pid: s.pid.trim().toUpperCase(), brand, year, ...geo, weights });
    }
    case 'what_if': {
      if (typeof s.factor !== 'string' || !s.factor) return { kind: 'help' };
      const direction = s.direction === 'less' || s.direction === 'down' ? 'down' : s.direction === undefined || s.direction === null || s.direction === 'more' || s.direction === 'up' ? 'up' : String(s.direction);
      return done({ factor: s.factor, direction, brand, year, ...geo, weights });
    }
    case 'missed':
    case 'drift':
      return done({ brand, year, baseYear: base ?? year - 1, minDecile: int(s.minDecile) ?? 6, ...geo, weights });
  }
}
