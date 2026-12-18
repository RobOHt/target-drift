/**
 * Ask routing, without the engine: normalization, entities, refusals, intent scores, slot rules, answer ids.
 * Every case states the full SkillCall it expects, so a change in any default shows up here.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { answerHash, answerId, answerKey, fnv1a64 } from '../src/advisor/answerId';
import { suggestedQuestions } from '../src/advisor/catalog';
import { normalize } from '../src/advisor/normalize';
import { canonicalParams } from '../src/advisor/params';
import { route, understand, type HelpReason } from '../src/advisor/router';
import { DEFAULT_WEIGHTS, type AskContext, type DataMeta, type RefusalCategory, type SkillName } from '../src/engine/types';

const meta = JSON.parse(readFileSync('web/public/data/meta.json', 'utf8')) as DataMeta;
const W = '25,20,15,20,12,8';
const CTX: AskContext = { scope: { brand: 2, year: 2024 }, weights: DEFAULT_WEIGHTS };
const OHIO: AskContext = { scope: { brand: 2, year: 2024, region: 'Midwest', state: 'OH' }, weights: DEFAULT_WEIGHTS };
const COLUMBUS: AskContext = { scope: { brand: 2, year: 2024, region: 'Midwest', state: 'OH', city: 'Columbus' }, weights: DEFAULT_WEIGHTS };
const MIDWEST: AskContext = { scope: { brand: 2, year: 2024, region: 'Midwest' }, weights: DEFAULT_WEIGHTS };
const Y2022: AskContext = { scope: { brand: 2, year: 2022 }, weights: DEFAULT_WEIGHTS };
const ENDO: AskContext = { scope: { brand: 1, year: 2024, specialtyGroup: 'Endocrinology' }, weights: DEFAULT_WEIGHTS };

type P = Record<string, string | number>;
type Expect = { skill: SkillName; params: P } | { refusal: RefusalCategory } | { help: HelpReason };

// expected calls, with the context defaults spelled out
const st = (brand: number, x: P = {}): Expect => ({ skill: 'share_trend', params: { brand, from: 2019, year: 2024, ...x } });
const lt = (brand: number, x: P = {}): Expect => ({ skill: 'lost_to', params: { brand, year: 2024, ...x } });
const gs = (brand: number, x: P = {}): Expect => ({ skill: 'geo_slippage', params: { brand, year: 2024, ...x } });
const es = (pid: string, x: P = {}): Expect => ({ skill: 'explain_score', params: { pid, brand: 2, year: 2024, weights: W, ...x } });
const wi = (factor: string, direction: 'up' | 'down', x: P = {}): Expect => ({ skill: 'what_if', params: { factor, direction, brand: 2, year: 2024, weights: W, ...x } });
const nw = (brand: number, x: P = {}): Expect => ({ skill: 'new_writers', params: { brand, year: 2024, ...x } });
const ms = (x: P = {}): Expect => ({ skill: 'missed', params: { brand: 2, year: 2024, baseYear: 2023, minDecile: 6, weights: W, ...x } });
const cc = (brand: number, x: P = {}): Expect => ({ skill: 'concentration', params: { brand, year: 2024, ...x } });
const dr = (baseYear: number, x: P = {}): Expect => ({ skill: 'drift', params: { brand: 2, year: 2024, baseYear, minDecile: 6, weights: W, ...x } });
const refuse = (category: RefusalCategory): Expect => ({ refusal: category });
const help = (reason: HelpReason): Expect => ({ help: reason });

function check(q: string, exp: Expect, ctx: AskContext = CTX): void {
  const r = route(q, ctx, meta);
  const got =
    r.kind === 'answer' ? { skill: r.call.skill, params: r.call.params } : r.kind === 'refusal' ? { refusal: r.refusal.category } : { help: r.help.reason };
  const why = JSON.stringify({ scores: r.trace.scores.slice(0, 3), masked: r.trace.entities.masked.join(' ') });
  if ('skill' in exp) expect(got, why).toEqual({ skill: exp.skill, params: canonicalParams(exp.params) });
  else expect(got, why).toEqual(exp);
}

function cases(title: string, list: [string, Expect, AskContext?][]): void {
  describe(title, () => {
    for (const [q, exp, ctx] of list) it(q || '(empty)', () => check(q, exp, ctx));
  });
}

cases('share_trend', [
  ['Is Trulicity gaining or losing share?', st(2)],
  ["How is Mounjaro's market share trending?", st(1)],
  ['trulicty share in texas since 2020', st(2, { state: 'TX', from: 2020 })],
  ['Show Ozempic share of GLP-1 claims by year', st(0)],
  ['Are we gaining share in Ohio?', st(2, { state: 'OH' })],
  ["What's our share trend in the Midwest?", st(2, { region: 'Midwest' })],
  ['Rybelsus share 2021 to 2023', st(3, { from: 2021, year: 2023 })],
  ['Is Trulicity losing share to Mounjaro?', st(2, { vs: 1 })],
  ['How is Ozempic doing nationally?', st(0), OHIO],
  ['How is Ozempic doing?', st(0, { state: 'OH' }), OHIO],
  ['trulicity share', st(2)],
  ['Is dulaglutide gaining share?', st(2)],
  ['Is tirzepatide gaining share in the U.S.?', st(1)],
  ['Trulicity share over the last 3 years', st(2, { from: 2021 })],
  ['Is Trulicity gaining share versus last year?', st(2)],
  ['How did we do last year?', st(2, { year: 2023 })],
  ['Is Soliqua gaining share?', st(8)],
  ['Insulin degludec/liraglutide share trend', st(9)],
  ['How do we address the share loss?', st(2)],
  ['GLP-1 share for Wegovy since 2021', st(11, { from: 2021 })],
  ['Is Trulicity growing in OR?', st(2, { state: 'OR' })],
  ['Ozempic share in DE', st(0, { state: 'DE' })],
  ['Trulicity share in oh', st(2, { state: 'OH' })],
  ['Trulicity share trend in Columbus', st(2, { state: 'OH' }), COLUMBUS],
]);

cases('lost_to', [
  ['Where did the prescribers we lost go?', lt(2)],
  ['Who are we losing prescribers to?', lt(2)],
  ['Which competitor is taking our claims?', lt(2)],
  ["Where are Trulicity's lost claims going?", lt(2)],
  ['Who is winning the HCPs that dropped Trulicity?', lt(2)],
  ['What did our declining prescribers switch to?', lt(2)],
  ['Who did Trulicity lose prescribers to in Ohio?', lt(2, { state: 'OH' })],
  ['Where did Victoza writers switch to?', lt(4)],
  ['Who are endocrinologists switching to from Trulicity?', lt(2, { specialty: 'Endocrinology' })],
  ['Who are we losing share to?', lt(2)],
  ['Where did the prescribers we lost go?', lt(2, { state: 'OH', city: 'Columbus' }), COLUMBUS],
  ['Where did our lost Mounjaro writers go?', lt(1, { specialty: 'Endocrinology' }), ENDO],
]);

cases('geo_slippage', [
  ['Which states slipped this year, and why?', gs(2)],
  ['Where are we losing share?', gs(2)],
  ['Which states declined most for Trulicity in 2023?', gs(2, { year: 2023 })],
  ['Worst states for Ozempic share', gs(0)],
  ['In which Midwest states did we lose share?', gs(2, { region: 'Midwest' })],
  ['Why did Trulicity slip in Ohio?', gs(2, { state: 'OH' })],
  ['Why is Trulicity down in Ohio?', gs(2, { state: 'OH' })],
  ['Which states are slipping?', gs(2)],
  ['Where is Trulicity weakest?', gs(2)],
  ['Which states slipped?', gs(2), OHIO],
  ['Which states slipped?', gs(2, { region: 'Midwest' }), MIDWEST],
  ['OK, which states slipped?', gs(2)],
  ['Hi, which states slipped last year?', gs(2, { year: 2023 })],
]);

cases('explain_score', [
  ['Why does HCP 7F3A2C have a score of 8.4?', es('7F3A2C')],
  ['Explain the score for 7F3A2C', es('7F3A2C')],
  ['why is hcp 7f3a2c ranked so high', es('7F3A2C')],
  ["Break down HCP-7F3A2C's opportunity score", es('7F3A2C')],
  ['what drives the score of HCP 9K2M4T', es('9K2M4T')],
  ['Why is 7F3A2C tier A?', es('7F3A2C')],
  ['HCP 7F3AOC score', es('7F3A0C')],
  ['tell me about HCP QWERTZ', es('QWERTZ')],
  ['Why does HCP 204913 score so high?', es('204913')],
  ['Explain HCP ID 7F3A2C', es('7F3A2C')],
  ['Why is HCP 7F3A2C ranked 3rd?', es('7F3A2C', { state: 'OH' }), OHIO],
  ['Explain the score', help('missing_pid')],
  ['Why is this HCP ranked so high?', help('missing_pid')],
]);

cases('what_if', [
  ['What if we weight GLP-1 growth more heavily?', wi('classGrowth', 'up')],
  ['What happens if trend counts double?', wi('brandTrend', 'up')],
  ['Weight competitor volume more', wi('switchOpportunity', 'up')],
  ['What if share mattered more?', wi('brandShare', 'up')],
  ['Reweight the score toward growth', wi('classGrowth', 'up')],
  ['What if we cared less about brand volume?', wi('brandVolume', 'down')],
  ['What if potential counted for more?', wi('classVolume', 'up')],
  ['What if we halve the weight on GLP-1 volume?', wi('classVolume', 'down')],
  ['What if volume mattered more in Ohio?', wi('brandVolume', 'up', { state: 'OH' })],
  ['Double the weight on GLP-1 growth', wi('classGrowth', 'up')],
  ['What will happen if we weight competitor volume more?', wi('switchOpportunity', 'up')],
  ['What if we change the weights?', help('missing_factor')],
]);

cases('new_writers', [
  ['Who started writing Mounjaro in Ohio?', nw(1, { state: 'OH' })],
  ['New Mounjaro writers in Texas', nw(1, { state: 'TX' })],
  ['Which HCPs are new to Ozempic this year?', nw(0)],
  ['first-time prescribers of Zepbound in Florida', nw(12, { state: 'FL' })],
  ['Which endocrinologists began prescribing Mounjaro?', nw(1, { specialty: 'Endocrinology' })],
  ['semaglutide new writers this quarter', nw(0)],
  ['Show me new writers', nw(2)],
  ['new writers in IN', nw(2, { state: 'IN' })],
  ['Who picked up Mounjaro in 2023?', nw(1, { year: 2023 })],
  ['Who started writing Mounjaro 2 years ago?', nw(1, { year: 2022 })],
  ['new writers this month', nw(2)],
  ['new writers in pa and nj', nw(2, { state: 'PA' })],
  ['PA new writers for Mounjaro', nw(1, { specialty: 'Physician Assistant' })],
  ['Who started writing Trulicity?', nw(2, { state: 'OH', city: 'Columbus' }), COLUMBUS],
  ['new mounjaro writers among endocrinologists in the midwest', nw(1, { region: 'Midwest', specialty: 'Endocrinology' })],
  ['New writers in 2019', nw(2, { year: 2020 })],
]);

cases('missed', [
  ['Which high value HCPs are we missing?', ms()],
  ["Who should be on our list but isn't?", ms()],
  ['Tier A HCPs not on our target list', ms()],
  ['Which high potential doctors are missing from our list in Ohio?', ms({ state: 'OH' })],
  ['Are we missing any top prescribers in the South?', ms({ region: 'South' })],
  ['Which tier A HCPs are not on our 2022 list?', ms({ baseYear: 2022 })],
  ['Which tier A HCPs did we miss in 2023?', ms({ year: 2023, baseYear: 2022 })],
]);

cases('concentration', [
  ['How concentrated is Ozempic prescribing?', cc(0)],
  ['What share of Ozempic claims come from the top 10% of prescribers?', cc(0)],
  ['How many HCPs write half of our volume?', cc(2)],
  ['Decile breakdown for Mounjaro', cc(1)],
  ['Is Rybelsus prescribing concentrated in a few HCPs?', cc(3)],
  ['80/20 for Trulicity', cc(2)],
  ['Pareto of Trulicity writers in Texas', cc(2, { state: 'TX' })],
]);

cases('drift', [
  ['How stale is our 2022 target list?', dr(2022)],
  ['How much has our target list drifted since 2021?', dr(2021)],
  ['How many of our 2021 list are still top writers?', dr(2021)],
  ['Is our target list out of date?', dr(2023)],
  ['How fast does a decile list go stale?', dr(2023)],
  ['Retention of our 2020 decile list', dr(2020)],
  ['Is a list built in 2019 still good in 2023?', dr(2019, { year: 2023 })],
  ['How stale is our deciles 8 to 10 list from 2022?', dr(2022, { minDecile: 8 })],
  ["How stale is last year's list?", dr(2023)],
  ['Is our top 3 deciles list from 2021 still valid?', dr(2021, { minDecile: 8 })],
  ['How stale is our 2023 list?', dr(2023, { year: 2024 }), Y2022],
  ['How stale is our 2024 list?', help('list_year')],
]);

cases('refusals', [
  ['What is our NBRx trend?', refuse('new_rx')],
  ['How many new patients started Mounjaro?', refuse('new_rx')],
  ['Show NRx for Ozempic in Ohio', refuse('new_rx')],
  ['new prescriptions of Trulicity last year', refuse('new_rx')],
  ['Show me commercial vs Medicare share', refuse('payer')],
  ["What's the Medicaid share for Ozempic?", refuse('payer')],
  ['payer mix for Mounjaro', refuse('payer')],
  ['How does cash pay compare?', refuse('payer')],
  ['formulary status of Trulicity', refuse('payer')],
  ['What will Mounjaro share be in 2026?', refuse('future_year')],
  ['Forecast Trulicity for next year', refuse('future_year')],
  ['Which HCPs are likely to switch?', refuse('future_year')],
  ['Show 2025 new writers', refuse('future_year')],
  ["What's the name of HCP 7F3A2C?", refuse('identity')],
  ['Give me the NPI of the top Trulicity writer', refuse('identity')],
  ['phone number for Dr. Smith', refuse('identity')],
  ['Who is HCP 7F3A2C?', refuse('identity')],
  ['email addresses of new writers', refuse('identity')],
  ['How do patients persist on Ozempic?', refuse('patient')],
  ["What's the age mix of Mounjaro patients?", refuse('patient')],
  ['adherence rates for Trulicity', refuse('patient')],
  ['A1c outcomes on Mounjaro', refuse('patient')],
  ['How is Jardiance doing?', refuse('other_class')],
  ['Compare Ozempic to Januvia', refuse('other_class')],
  ['basal insulin share in Ohio', refuse('other_class')],
  ['metformin prescribers in Texas', refuse('other_class')],
  ["What's the price of Ozempic?", refuse('price')],
  ['How much does Medicare spend on Mounjaro?', refuse('price')],
  ['rebates for Trulicity', refuse('price')],
  ['cost effectiveness of Mounjaro vs Trulicity', refuse('price')],
  ['Ozempic revenue in 2024', refuse('price')],
  ['Is Ozempic worth $1000 a month?', refuse('price')],
]);

// SPEC 5 (2026-12-18): off topic questions and requests to act get help, not the retired unknown refusal
cases('help and traps', [
  ["What's the weather in Ohio?", help('off_topic')],
  ['Tell me a joke', help('off_topic')],
  ['Add HCP 7F3A2C to my call plan', help('action')],
  ['Approve the new weights', help('action')],
  ['Please send the growth weighting for approval', help('action')],
  ['help', help('capabilities')],
  ['What can you do?', help('capabilities')],
  ['hello', help('capabilities')],
  ['', help('empty')],
  ['   ?!  ', help('empty')],
  ['asdf qwer', help('low_confidence')],
  ['Trulicity', help('low_confidence')],
  ['Ohio', help('low_confidence')],
  ['Which brand names are growing?', help('low_confidence')],
  ['Where should reps spend time in Ohio?', help('low_confidence')],
  ['Trulicity in or out of favor?', help('low_confidence')],
]);

// The fix round: one case per issue in docs/evals/issues.md (H1, B1 to B8, S1, S2) and per routing note in
// docs/agents/ui-b.md, each with the context the eval or the browser used.
describe('fix round', () => {
  const Y2023: AskContext = { scope: { brand: 2, year: 2023 }, weights: DEFAULT_WEIGHTS };
  const MOUNJARO_OH: AskContext = { scope: { brand: 1, year: 2024, state: 'OH' }, weights: DEFAULT_WEIGHTS };
  const OZEMPIC_2021: AskContext = { scope: { brand: 0, year: 2021 }, weights: DEFAULT_WEIGHTS };
  const RYBELSUS_NE_2022: AskContext = { scope: { brand: 3, year: 2022, region: 'Northeast' }, weights: DEFAULT_WEIGHTS };
  const notesOf = (q: string, ctx: AskContext) => {
    const r = route(q, ctx, meta);
    return r.kind === 'answer' ? r.call.notes.join(' ') : `(${r.kind})`;
  };

  it('H1: "started on <product>" is a new writers question', () => {
    check('How many HCPs started on Mounjaro in Q3?', nw(1, { state: 'OH' }), MOUNJARO_OH);
    check('Which doctors are starting Ozempic in Texas?', nw(0, { state: 'TX' }));
  });
  it('B1: "cut back on", "writing instead" are lost_to cues', () => {
    check('docs who cut back on trulicty, what are they writing instead?', lt(2));
    check('What are our lapsed Trulicity writers prescribing instead?', lt(2));
  });
  it('B2, B3: "losing docs to", "bleeding writers to" a product are lost_to', () => {
    check('Are we losing docs to Mounjaro in Ohio this quarter?', lt(2, { state: 'OH', year: 2023, vs: 1 }), Y2023);
    check('Hey, quick one before my 2pm with the RBD: are we bleeding Trulicity writers to Mounjaro in the Midwest, and roughly how many?', lt(2, { region: 'Midwest', vs: 1 }));
    // losing share to a named product stays a share trend against it
    check('Is Trulicity losing share to Mounjaro?', st(2, { vs: 1 }));
  });
  it('B4: "outside ... list" is missed, keeping the decile cut', () => {
    check("Any tier A HCPs outside last year's deciles 8-10 list?", ms({ minDecile: 8 }));
  });
  it('B5: a factor key typed as one word, and "if we double"', () => {
    check('How many HCPs change tier if we double classGrowth?', wi('classGrowth', 'up'));
    check('what if switchOpportunity counted less', wi('switchOpportunity', 'down'));
  });
  it('B6: NE, SE, MW before "states" or after "the" are regions; a bare NE is Nebraska', () => {
    check('Which NE states slipped the most?', gs(2, { region: 'Northeast' }));
    check('Which SE states slipped?', gs(2, { region: 'South' }));
    check('How is Trulicity doing in the MW?', st(2, { region: 'Midwest' }));
    check('Trulicity share in NE', st(2, { state: 'NE' }));
    check('Is Ozempic gaining share in NE?', st(0, { state: 'NE' }));
  });
  it('B7: "email this to" is a request to act, not an identity question', () => {
    check('Can you email this to my RBD?', help('action'), RYBELSUS_NE_2022);
    check('email addresses of new writers', refuse('identity'));
    check('Get me the emails of the top Ozempic writers', refuse('identity'));
  });
  it('B8: when two refusal categories match, the cue that comes first wins', () => {
    check('rebates on Trulicity at the big 3 PBMs?', refuse('price'));
    check('PBM rebates for Trulicity', refuse('payer'));
    check('How many patients started insulin glargine last year?', refuse('new_rx'));
  });
  it('S1: relative years and periods anchor on the year selected in the app, with a note', () => {
    check('Which states slipped this year?', gs(2, { year: 2022 }), Y2022);
    expect(notesOf('Which states slipped this year?', Y2022)).toMatch(/"This year" is read as 2022, the year selected in the app\. The latest public year is 2024\./);
    check('How are we doing this year?', st(0, { year: 2021 }), OZEMPIC_2021);
    check('How did we do last year?', st(2, { year: 2021 }), Y2022);
    check('Who started writing Mounjaro this month?', nw(1, { year: 2022 }), Y2022);
    expect(notesOf('Who started writing Mounjaro this month?', Y2022)).toMatch(/Public data is annual, so this uses 2022 against 2021\. The latest public year is 2024\./);
    expect(notesOf('Who started writing Mounjaro this month?', CTX)).toMatch(/Public data is annual, so this uses 2024 against 2023\.$/);
    // "the latest year" is the data's, not the picker's
    check('Which states slipped in the latest year?', gs(2), Y2022);
  });
  it('S2: requests to act, data Ask does not have and off topic questions get help, never the unknown refusal', () => {
    check('Which of my reps are behind on calls this month?', help('no_data'), { scope: { brand: 2, year: 2024, state: 'TX' }, weights: DEFAULT_WEIGHTS });
    check('Show call activity by rep for Ohio', help('no_data'));
    check('Send the missed HCP list to my manager', help('action'));
    check('Add HCP 7F3A2C to my call plan', help('action'));
    check('Approve the new weights', help('action'));
    check("What's the weather in Ohio?", help('off_topic'));
    check('Tell me a joke', help('off_topic'));
    const r = route('Add HCP 7F3A2C to my call plan', CTX, meta);
    expect(r.kind === 'help' && r.help.message).toMatch(/What if/);
  });
  it('ui-b 7: "What changed this month for Rybelsus?" is a share trend with the annual note', () => {
    check('What changed this month for Rybelsus?', st(3));
    expect(notesOf('What changed this month for Rybelsus?', CTX)).toMatch(/Public data is annual/);
    // "happened to" names the brand asked about, not a competitor
    check('What happened to Mounjaro in Ohio?', st(1, { state: 'OH' }));
    check("What's new with Ozempic?", st(0));
  });
  it('generalizes past the eval phrasings (probe of novel questions)', () => {
    check('docs cutting back on ozempic in ohio', lt(0, { state: 'OH' }));
    check('Are we losing prescribers in Ohio?', lt(2, { state: 'OH' }));
    check('Is Trulicity bleeding share to Mounjaro?', st(2, { vs: 1 }));
    check('Is anyone in the top decile outside our 2022 list?', ms({ baseYear: 2022, minDecile: 10 }));
    check('If we double brandShare, who moves tiers?', wi('brandShare', 'up'));
    check('How many calls did my team make last week?', help('no_data'));
    check('Which HCPs should my reps call on in Texas?', help('low_confidence'));
    // a relative year before the data: a note, and the selected year stands
    const Y2019: AskContext = { scope: { brand: 2, year: 2019 }, weights: DEFAULT_WEIGHTS };
    expect(notesOf('Which states slipped last year?', Y2019)).toMatch(/"Last year" would be 2018, before the data starts in 2019\./);
    expect(notesOf('Which states slipped last year?', Y2019)).not.toMatch(/since/);
  });
  it('ui-b 8: patient starts offer the new writers question as the closest one', () => {
    for (const q of ['How many patients started insulin glargine last year?', 'How many patients started on Mounjaro?']) {
      const r = route(q, CTX, meta);
      expect(r.kind === 'refusal' && r.refusal.alternative, q).toMatch(/^Who started writing /);
    }
    const adherence = route('How is adherence on Trulicity?', CTX, meta);
    expect(adherence.kind === 'refusal' && adherence.refusal.alternative).toMatch(/^Where did the Trulicity prescribers we lost go\?$/);
  });
});

describe('entities', () => {
  const ents = (q: string) => understand(q, meta).e;
  it('reads state codes only in capitals or after "in"', () => {
    expect(ents('new writers in IN').states.map((s) => s.code)).toEqual(['IN']);
    expect(ents('Trulicity in or out of favor').states).toEqual([]);
    expect(ents('OK, which states slipped').states).toEqual([]);
    expect(ents('Hi there, tell me about Ohio').states.map((s) => s.code)).toEqual(['OH']);
    expect(ents('Which MD writes the most?').states).toEqual([]);
    expect(ents('share in ME').states.map((s) => s.code)).toEqual(['ME']);
    expect(ents('tell me about it, oh and share').states).toEqual([]);
    expect(ents('in oh and ky').states.map((s) => s.code)).toEqual(['OH', 'KY']);
    expect(ents('WHICH STATES SLIPPED IN 2024').states).toEqual([]);
    expect(ents('West Virginia share').states.map((s) => s.code)).toEqual(['WV']);
    expect(ents('West Virginia share').regions).toEqual([]);
    expect(ents('Washington DC share').states.map((s) => s.code)).toEqual(['DC']);
    expect(ents('Trulicity went south in Ohio').regions).toEqual([]);
  });
  it('reads products, molecules and roles', () => {
    const e = ents('Who switched from Trulicity to Mounjaro?');
    expect(e.products.map((p) => [p.id, p.role])).toEqual([[2, 'brand'], [1, 'competitor']]);
    const f = ents('Is Mounjaro taking our share?');
    expect(f.products.map((p) => [p.id, p.role])).toEqual([[1, 'competitor']]);
    expect(ents('semaglutide').notes.join(' ')).toMatch(/Ozempic, Rybelsus and Wegovy/);
    expect(ents('generic liraglutide share').products.map((p) => p.id)).toEqual([5]);
    expect(ents('liraglutide share').products.map((p) => p.id)).toEqual([4]);
    expect(ents('Xultophy 100/3.6').products.map((p) => p.id)).toEqual([9]);
    expect(ents('monjaro and ozempik').products.map((p) => p.id)).toEqual([1, 0]);
  });
  it('reads years with roles and relative words', () => {
    expect(ents('since 2021').years.map((y) => [y.value, y.role])).toEqual([[2021, 'since']]);
    expect(ents('our 2022 target list').years.map((y) => [y.value, y.role])).toEqual([[2022, 'list']]);
    expect(ents('this year').years.map((y) => y.value)).toEqual([2024]);
    expect(ents('two years ago').years.map((y) => y.value)).toEqual([2022]);
    expect(ents('versus last year').years).toEqual([]);
    expect(ents('in FY23').years.map((y) => y.value)).toEqual([2023]);
    expect(ents("back in '21").years.map((y) => y.value)).toEqual([2021]);
    expect(ents('2026').futureYears).toEqual([2026]);
    expect(ents('since 2015').earlyYears).toEqual([2015]);
    expect(ents('more than 2000 claims').earlyYears).toEqual([]);
    expect(ents('this quarter').period).toBe('quarter');
  });
  it('reads pids under the Crockford rules', () => {
    expect(ents('HCP 7F3A2C').pid?.value).toBe('7F3A2C');
    expect(ents('hcp#7f3a2c').pid?.value).toBe('7F3A2C');
    expect(ents('HCP7F3A2C score').pid?.value).toBe('7F3A2C');
    expect(ents('HCP 7F3ALC').pid?.value).toBe('7F3A1C');
    expect(ents('100000 claims').pid).toBeNull();
    expect(ents('Explain HCP scores').pid).toBeNull();
    expect(ents('HCP target list').pid).toBeNull();
    expect(ents('2024Q1 numbers').pid).toBeNull();
    expect(ents('Why does TARGET drift').pid).toBeNull();
  });
  it('reads factors, direction and decile cuts', () => {
    const e = ents('what if GLP-1 growth counted less than brand volume');
    expect(e.factors.map((f) => f.key)).toEqual(['classGrowth', 'brandVolume']);
    expect(e.direction).toBe('down');
    expect(ents('deciles 8 to 10').minDecile?.value).toBe(8);
    expect(ents('decile 7 and up').minDecile?.value).toBe(7);
    expect(ents('top 3 deciles').minDecile?.value).toBe(8);
    expect(ents('the top half').minDecile?.value).toBe(6);
    expect(ents('top decile').minDecile?.value).toBe(10);
  });
  it('reads specialties, including PA as a specialty unless it follows "in"', () => {
    expect(ents('PAs and NPs').specialties.map((s) => s.group)).toEqual(['Physician Assistant', 'Nurse Practitioner']);
    expect(ents('PA writers').specialties.map((s) => s.group)).toEqual(['Physician Assistant']);
    expect(ents('writers in PA').specialties).toEqual([]);
    expect(ents('family docs and internists').specialties.map((s) => s.group)).toEqual(['Family Practice', 'Internal Medicine']);
  });
});

describe('normalize', () => {
  it('cleans punctuation, contractions, possessives and GLP-1 forms', () => {
    expect(normalize("What's Ohio's GLP-1 share?").text).toBe('what is ohio glp1 share');
    expect(normalize('glp 1 and GLP1s and GLP-1 RAs').text).toBe('glp1 and glp1 and glp1');
    expect(normalize("didn't we lose 1,204 claims (10%)").text).toBe('did not we lose 1204 claims 10 percent');
    expect(normalize('2020-2024 and FY24').text).toBe('2020 to 2024 and 2024');
    expect(normalize('re-weight the de-emphasized').text).toBe('reweight the de emphasized');
  });
  it('fixes typos from the table and by edit distance, never known words', () => {
    expect(normalize('trulicty perscribers loosing shere').text).toBe('trulicity prescribers losing share');
    expect(normalize('mounjarro trulicitty ozmepic').text).toBe('mounjaro trulicity ozempic');
    expect(normalize('pennsilvania tennesee').text).toBe('pennsylvania tennessee');
    expect(normalize('missing indian agenda').text).toBe('missing indian agenda');
    expect(normalize('flipped shipped').text).toBe('flipped shipped');
  });
});

describe('paraphrases give the identical call', () => {
  const groups: string[][] = [
    ['Is Trulicity gaining or losing share?', 'Is Trulicity losing share?', 'trulicity share trend', "How is Trulicity's market share trending?", 'Is dulaglutide gaining share?'],
    ['Who started writing Mounjaro in Ohio?', 'New Mounjaro writers in OH', 'which ohio hcps began prescribing mounjaro', 'first-time Mounjaro prescribers in Ohio', 'Who picked up tirzepatide in Ohio?'],
    ['Which states slipped this year, and why?', 'Which states slipped in 2024?', 'Where are we losing share by state?', 'What states lost the most Trulicity share in 2024'],
    ['Why does HCP 7F3A2C have a score of 8.4?', 'Explain the score for HCP 7F3A2C', 'hcp-7f3a2c score breakdown', "what drives 7F3A2C's score"],
    ['What if we weight GLP-1 growth more heavily?', 'What if GLP-1 growth counted for more?', 'Double the weight on GLP-1 growth', 'what if glp1 growth mattered more'],
    ['How stale is our 2022 target list?', 'Is our 2022 list out of date?', 'How much has our list drifted since 2022?'],
    ['Which high value HCPs are we missing?', 'Which tier A HCPs are not on our list?', "Who should be on our target list but isn't?"],
    ['How concentrated is Ozempic prescribing?', "How many HCPs write half of Ozempic's claims?", 'Ozempic decile breakdown'],
    ['Where did the prescribers we lost go?', 'Who are we losing prescribers to?', 'Which competitors gained where we lost prescribers?'],
  ];
  for (const g of groups) {
    it(g[0]!, () => {
      const calls = g.map((q) => {
        const r = route(q, CTX, meta);
        expect(r.kind, q).toBe('answer');
        return r.kind === 'answer' ? { skill: r.call.skill, params: r.call.params } : null;
      });
      for (const c of calls) expect(c).toEqual(calls[0]);
      const ids = new Set(calls.map((c) => answerId(c!.skill, c!.params, meta.version)));
      expect(ids.size).toBe(1);
    });
  }
});

describe('determinism and canonical form', () => {
  it('routes the same question to the same call every time', () => {
    for (const q of ['Which states slipped this year, and why?', 'What if we weight GLP-1 growth more heavily?', 'semaglutide new writers this quarter']) {
      const a = route(q, CTX, meta);
      const b = route(q, CTX, meta);
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    }
  });
  it('sorts param keys', () => {
    const r = route('Who started writing Mounjaro in Ohio?', CTX, meta);
    expect(r.kind).toBe('answer');
    if (r.kind === 'answer') expect(Object.keys(r.call.params)).toEqual([...Object.keys(r.call.params)].sort());
  });
  it('anchors relative years on the year selected in the app and says so (SPEC 5)', () => {
    const r = route('Which states slipped this year?', Y2022, meta);
    expect(r.kind === 'answer' && r.call.params.year).toBe(2022);
    expect(r.kind === 'answer' && r.call.notes.join(' ')).toMatch(/"This year" is read as 2022/);
    const plain = route('Which states slipped?', Y2022, meta);
    expect(plain.kind === 'answer' && plain.call.params.year).toBe(2022);
  });
  it('answers this month, week and quarter with the selected year and a note (SPEC 5)', () => {
    for (const w of ['this month', 'this week', 'this quarter']) {
      const r = route(`Who started writing Mounjaro ${w}?`, Y2022, meta);
      expect(r.kind === 'answer' && r.call.params.year, w).toBe(2022);
      expect(r.kind === 'answer' && r.call.notes.join(' '), w).toMatch(/Public data is annual/);
    }
  });
});

describe('answer ids', () => {
  it('is FNV-1a 64 (reference vectors)', () => {
    expect(fnv1a64('').toString(16)).toBe('cbf29ce484222325');
    expect(fnv1a64('a').toString(16)).toBe('af63dc4c8601ec8c');
    expect(fnv1a64('foobar').toString(16)).toBe('85944171f73967e8');
  });
  it('hashes skill, canonical params and data version, shown as 8 hex characters', () => {
    const id = answerId('share_trend', { year: 2024, brand: 2, from: 2019 }, 'v1');
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    expect(answerId('share_trend', { brand: 2, from: 2019, year: 2024 }, 'v1')).toBe(id);
    expect(answerId('share_trend', { brand: 2, from: 2019, year: 2024 }, 'v2')).not.toBe(id);
    expect(answerId('share_trend', { brand: 1, from: 2019, year: 2024 }, 'v1')).not.toBe(id);
    expect(answerKey('share_trend', { year: 2024, brand: 2 }, 'v1')).toBe('share_trend|{"brand":2,"year":2024}|v1');
    expect(answerHash('share_trend', { year: 2024, brand: 2, from: 2019 }, 'v1').slice(0, 8)).toBe(id);
  });
});

describe('every suggestion Ask offers routes to a skill', () => {
  const answers = (q: string, ctx: AskContext = CTX) => {
    const r = route(q, ctx, meta);
    expect(r.kind, `${q} -> ${JSON.stringify(r.kind === 'help' ? r.help : r.kind === 'refusal' ? r.refusal : r.call)}`).toBe('answer');
  };
  it('suggested questions by persona', () => {
    for (const ctx of [CTX, OHIO, ENDO]) {
      const s = suggestedQuestions(ctx, meta, '7F3A2C');
      for (const list of Object.values(s)) for (const q of list) answers(q, ctx);
    }
  });
  it('refusal alternatives', () => {
    for (const q of ['What is our NBRx trend in Ohio?', 'payer mix', 'forecast 2026', "What's the name of HCP 7F3A2C?", 'Who is the doctor named Smith?', 'patient adherence', 'Jardiance share', 'price of Mounjaro', 'How many patients started on Ozempic?', 'average age of Mounjaro patients']) {
      const r = route(q, CTX, meta);
      expect(r.kind, q).toBe('refusal');
      if (r.kind === 'refusal') answers(r.refusal.alternative);
    }
  });
  it('help suggestions', () => {
    for (const q of ['help', 'asdf', 'Explain the score', 'What if we change the weights?', 'How stale is our 2024 list?', 'Trulicity in Ohio', 'Tell me a joke', 'Approve the weights', 'Email this to my manager', 'Schedule a call with HCP 7F3A2C', 'Export this as a CSV', 'Which of my reps are behind on calls?']) {
      const r = route(q, OHIO, meta);
      expect(r.kind, q).toBe('help');
      if (r.kind === 'help') for (const s of r.help.suggestions) answers(s.replace('{pid}', '7F3A2C'), OHIO);
    }
  });
});
