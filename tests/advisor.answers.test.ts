/**
 * Ask answers on the real engine and the real shipped data (node DuckDB, same SQL as the browser).
 *
 * For every skill and several contexts: the answer is the expected skill, every number in the narrative is
 * listed and traces to the skill result (groundingCheck with the trace), the text is clean, and follow-ups
 * route back to skills. Then: the same question twice gives the same id and narrative, paraphrases give the
 * same id, and key figures agree with independent queries and with the engine's own reports.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { askWithTrace } from '../src/advisor/ask';
import { groundingCheck, rendersAs } from '../src/advisor/grounding';
import { route } from '../src/advisor/router';
import type { GeoSlippageData, LostToData, MissedData, NewWritersData, ShareTrendData, WhatIfData } from '../src/advisor/skills';
import { isProblem, reweight } from '../src/advisor/skills';
import type { Db } from '../src/engine/db';
import { createEngine } from '../src/engine/engine';
import { openNodeData } from '../src/engine/node-data';
import { DEFAULT_WEIGHTS, type Answer, type AskContext, type Engine, type SkillName, type Weights } from '../src/engine/types';

let db: Db;
let engine: Engine;

beforeAll(async () => {
  const data = await openNodeData();
  db = data.db;
  engine = createEngine(data.db, data.meta);
}, 120_000);

afterAll(async () => {
  await db?.close();
});

const ctx = (brand: number, year: number, extra: Partial<AskContext['scope']> = {}, weights: Weights = DEFAULT_WEIGHTS): AskContext => ({
  scope: { brand, year, ...extra },
  weights,
});
const US_TRULICITY = ctx(2, 2024);
const OHIO_MOUNJARO = ctx(1, 2024, { region: 'Midwest', state: 'OH' });
const MIDWEST_OZEMPIC_2023 = ctx(0, 2023, { region: 'Midwest' });
const ENDO_TRULICITY_2022 = ctx(2, 2022, { specialtyGroup: 'Endocrinology' });
const COLUMBUS_TRULICITY = ctx(2, 2024, { region: 'Midwest', state: 'OH', city: 'Columbus' });
const GROWTH_WEIGHTS = ctx(2, 2024, {}, { brandVolume: 20, brandTrend: 20, brandShare: 10, classVolume: 20, switchOpportunity: 10, classGrowth: 20 });

async function answer(q: string, c: AskContext) {
  return askWithTrace(engine, q, c);
}

/** Checks every answer must pass. */
function expectWellFormed(a: Answer, trace: Parameters<typeof groundingCheck>[1]): void {
  const g = groundingCheck(a, trace);
  expect(g.problems, a.narrative).toEqual([]);
  expect(a.answerId).toMatch(/^[0-9a-f]{8}$/);
  expect(a.narrative.length).toBeGreaterThan(20);
  expect(a.followUps.length).toBeLessThanOrEqual(3);
  expect(a.progress).toMatch(/\d+ ms\)$/);
  for (const f of a.followUps) {
    const r = route(f, US_TRULICITY, engine.meta);
    expect(r.kind, `follow-up "${f}"`).toBe('answer');
  }
}

const SUITE: { q: string; c: AskContext; skill: SkillName }[] = [
  { q: 'Is Trulicity gaining or losing share?', c: US_TRULICITY, skill: 'share_trend' },
  { q: 'Is Mounjaro gaining share?', c: OHIO_MOUNJARO, skill: 'share_trend' },
  { q: 'How is our share trending in the Midwest since 2020?', c: MIDWEST_OZEMPIC_2023, skill: 'share_trend' },
  { q: 'Is Zepbound gaining share?', c: US_TRULICITY, skill: 'share_trend' },
  { q: 'Where did the prescribers we lost go?', c: US_TRULICITY, skill: 'lost_to' },
  { q: 'Who are we losing prescribers to?', c: OHIO_MOUNJARO, skill: 'lost_to' },
  { q: 'Where did our lost writers go?', c: ENDO_TRULICITY_2022, skill: 'lost_to' },
  { q: 'Which states slipped this year, and why?', c: US_TRULICITY, skill: 'geo_slippage' },
  { q: 'Which states slipped?', c: MIDWEST_OZEMPIC_2023, skill: 'geo_slippage' },
  { q: 'Why did Trulicity slip in Ohio?', c: US_TRULICITY, skill: 'geo_slippage' },
  { q: 'What if we weight GLP-1 growth more heavily?', c: US_TRULICITY, skill: 'what_if' },
  { q: 'What if brand share mattered less?', c: OHIO_MOUNJARO, skill: 'what_if' },
  { q: 'What if competitor volume counted for more?', c: GROWTH_WEIGHTS, skill: 'what_if' },
  { q: 'Who started writing Mounjaro in Ohio?', c: US_TRULICITY, skill: 'new_writers' },
  { q: 'Show me new writers', c: COLUMBUS_TRULICITY, skill: 'new_writers' },
  { q: 'Which endocrinologists began prescribing Ozempic?', c: MIDWEST_OZEMPIC_2023, skill: 'new_writers' },
  { q: 'Which high value HCPs are we missing?', c: US_TRULICITY, skill: 'missed' },
  { q: 'Which tier A HCPs are not on our 2021 list?', c: OHIO_MOUNJARO, skill: 'missed' },
  { q: 'Are we missing any high value prescribers?', c: ENDO_TRULICITY_2022, skill: 'missed' },
  { q: 'How concentrated is Ozempic prescribing?', c: US_TRULICITY, skill: 'concentration' },
  { q: 'How many HCPs write half of our volume?', c: OHIO_MOUNJARO, skill: 'concentration' },
  { q: 'How concentrated is Wegovy prescribing in Alaska?', c: US_TRULICITY, skill: 'concentration' },
  { q: 'How stale is our 2022 target list?', c: US_TRULICITY, skill: 'drift' },
  { q: 'Is our target list out of date?', c: OHIO_MOUNJARO, skill: 'drift' },
  { q: 'How stale is our 2019 target list in 2020?', c: ENDO_TRULICITY_2022, skill: 'drift' },
];

describe('every skill answers, grounded, in several contexts', () => {
  for (const { q, c, skill } of SUITE) {
    it(`${skill}: ${q} [${JSON.stringify(c.scope)}]`, async () => {
      const { answer: a, trace } = await answer(q, c);
      expect(a.kind).toBe('answer');
      expect(a.call?.skill).toBe(skill);
      expect(a.sql.length).toBeGreaterThan(0);
      expect(a.sources).toMatch(/^CMS Medicare Part D Prescribers/);
      expect(a.numbers.length).toBeGreaterThan(0);
      expectWellFormed(a, trace.grounding);
    });
  }
});

describe('explain_score', () => {
  it('explains the top HCP of a call plan, ranked 1st there', async () => {
    const plan = await engine.callPlan({ scope: OHIO_MOUNJARO.scope, weights: DEFAULT_WEIGHTS, limit: 1 });
    const pid = plan.rows[0]!.pid;
    const { answer: a, trace } = await answer(`Why does HCP ${pid} have a score of 9.9?`, OHIO_MOUNJARO);
    expect(a.call?.skill).toBe('explain_score');
    expect(a.narrative).toContain(`HCP ${pid}`);
    expect(a.narrative).toContain('ranks **1st** of');
    expect(a.call?.notes.join(' ')).toMatch(/The question mentions a score of 9\.9/);
    expect(a.visual?.kind).toBe('factors');
    expect(a.nextStep?.action).toEqual({ type: 'open_hcp', hcpId: plan.rows[0]!.hcpId });
    expectWellFormed(a, trace.grounding);
  });
  it('turns an unknown pid into help with a real example pid', async () => {
    const { answer: a } = await answer('Why does HCP ZZZZZZ score so high?', US_TRULICITY);
    expect(a.kind).toBe('help');
    expect(a.followUps[0]).toMatch(/^Why does HCP [0-9A-Z]{6} have the score it has\?$/);
    expect(groundingCheck(a).problems).toEqual([]);
  });
  it('asks for a pid when none is given, with a real example', async () => {
    const { answer: a } = await answer('Explain the score', OHIO_MOUNJARO);
    expect(a.kind).toBe('help');
    const top = await engine.callPlan({ scope: OHIO_MOUNJARO.scope, weights: DEFAULT_WEIGHTS, limit: 1 });
    expect(a.followUps[0]).toBe(`Why does HCP ${top.rows[0]!.pid} have the score it has?`);
  });
});

describe('the same question twice gives the same answer', () => {
  const questions: [string, AskContext][] = [
    ['Which states slipped this year, and why?', US_TRULICITY],
    ['Where did the prescribers we lost go?', OHIO_MOUNJARO],
    ['What if we weight GLP-1 growth more heavily?', US_TRULICITY],
    ['How stale is our 2022 target list?', US_TRULICITY],
    ['What is our NBRx trend?', US_TRULICITY],
  ];
  for (const [q, c] of questions) {
    it(q, async () => {
      const a = (await answer(q, c)).answer;
      const b = (await answer(q, c)).answer;
      expect(b.answerId).toBe(a.answerId);
      expect(b.narrative).toBe(a.narrative);
      expect(b.numbers).toEqual(a.numbers);
      expect(b.visual).toEqual(a.visual);
      expect(b.followUps).toEqual(a.followUps);
      expect(b.nextStep).toEqual(a.nextStep);
      // the SQL is exactly what ran; only the engine's per-report temp table number differs between runs
      const seq = (sql: string[]) => sql.map((s) => s.replace(/drift_sets_\d+/g, 'drift_sets_N'));
      expect(seq(b.sql)).toEqual(seq(a.sql));
    });
  }
});

describe('paraphrases give the same answer id', () => {
  const groups: [AskContext, string[]][] = [
    [US_TRULICITY, ['Is Trulicity gaining or losing share?', 'trulicity share trend', "How is Trulicity's market share trending?", 'Is dulaglutide gaining share?']],
    [US_TRULICITY, ['Who started writing Mounjaro in Ohio?', 'New Mounjaro writers in OH', 'which ohio hcps began prescribing mounjaro', 'Who picked up tirzepatide in Ohio?']],
    [US_TRULICITY, ['Which states slipped this year, and why?', 'Which states slipped in 2024?', 'Where are we losing share by state?']],
    [OHIO_MOUNJARO, ['Which high value HCPs are we missing?', 'Which tier A HCPs are not on our list?', "Who should be on our target list but isn't?"]],
    [US_TRULICITY, ['What if we weight GLP-1 growth more heavily?', 'What if GLP-1 growth counted for more?', 'Double the weight on GLP-1 growth']],
  ];
  for (const [c, qs] of groups) {
    it(qs[0]!, async () => {
      const answers = [];
      for (const q of qs) answers.push((await answer(q, c)).answer);
      const ids = new Set(answers.map((a) => a.answerId));
      expect(ids.size, answers.map((a) => `${a.question} -> ${a.answerId}`).join('\n')).toBe(1);
      expect(new Set(answers.map((a) => a.narrative)).size).toBe(1);
    });
  }
});

describe('figures agree with independent queries and engine reports', () => {
  it('share_trend matches a direct sum over geo', async () => {
    const { trace } = await answer('Is Trulicity gaining or losing share?', US_TRULICITY);
    const d = (trace.outcome as { data: ShareTrendData }).data;
    const [r] = await engine.sql<{ b: number; c: number }>(
      `SELECT sum(claims) FILTER (WHERE product_id = 2)::DOUBLE AS b, sum(claims)::DOUBLE AS c FROM geo WHERE level = 'national' AND "year" = 2024`,
    );
    expect(d.last.share).toBeCloseTo(r!.b / r!.c, 12);
    expect(d.direction).toBe('losing');
  });

  it('missed equals the drift report count of tier A HCPs off the list', async () => {
    for (const c of [US_TRULICITY, OHIO_MOUNJARO]) {
      const { trace } = await answer('Which high value HCPs are we missing?', c);
      const d = (trace.outcome as { data: MissedData }).data;
      const report = await engine.drift({ scope: c.scope, list: { kind: 'deciles', baseYear: 2023, minDecile: 6 }, weights: c.weights });
      expect(d.missing).toBe(report.missingTierA);
      expect(d.missing).toBeLessThanOrEqual(d.tierA);
    }
  });

  it('new_writers equals the call plan segment count', async () => {
    const { trace } = await answer('Who started writing Mounjaro in Ohio?', US_TRULICITY);
    const d = (trace.outcome as { data: NewWritersData }).data;
    const plan = await engine.callPlan({ scope: { brand: 1, year: 2024, state: 'OH' }, weights: DEFAULT_WEIGHTS, limit: 1 });
    expect(d.count).toBe(plan.segmentCounts.new_writer);
    expect(d.top.every((w, i) => i === 0 || d.top[i - 1]!.b1 >= w.b1)).toBe(true);
  });

  it('lost_to matched and unmatched claims add up to the loss', async () => {
    const { trace } = await answer('Where did the prescribers we lost go?', US_TRULICITY);
    const d = (trace.outcome as { data: LostToData }).data;
    const matched = d.competitors.reduce((s, c) => s + c.matched, 0);
    expect(matched + d.unmatched).toBeCloseTo(d.lost, 0);
    expect(d.lapsedLost + d.shrinkLost).toBe(d.lost);
    expect(d.lapsedHcps + d.shrinkHcps).toBe(d.decliners);
    expect(d.top!.matched).toBeGreaterThan(0);
  });

  it('geo_slippage ranks the 50 states and DC by share change', async () => {
    const { trace } = await answer('Which states slipped this year, and why?', US_TRULICITY);
    const d = (trace.outcome as { data: GeoSlippageData }).data;
    expect(d.compared).toBe(51);
    const shares = (await engine.stateShares(2, 2024)).filter((s) => d.ranking.some((r) => r.code === s.state));
    const worst = shares.sort((a, b) => a.ds - b.ds)[0]!;
    expect(d.worst[0]!.code).toBe(worst.state);
    expect(d.worst[0]!.lapsedLost + d.worst[0]!.shrinkLost).toBe(d.worst[0]!.lost);
  });

  it('what_if counts every scored HCP once, and its weights keep the total', async () => {
    const { trace } = await answer('What if we weight GLP-1 growth more heavily?', US_TRULICITY);
    const d = (trace.outcome as { data: WhatIfData }).data;
    expect(d.up + d.down + d.same).toBe(d.total);
    expect(Object.values(d.to).reduce((s, w) => s + w, 0)).toBe(100);
    expect(d.to.classGrowth).toBe(16);
    expect(d.riser === null || d.riser.tierTo < d.riser.tierFrom).toBe(true);
  });
});

describe('reweight (largest remainder)', () => {
  it('doubles the named factor and keeps integers that sum to the same total', () => {
    expect(reweight(DEFAULT_WEIGHTS, 'classGrowth', 'up')).toEqual({ brandVolume: 23, brandTrend: 18, brandShare: 14, classVolume: 18, switchOpportunity: 11, classGrowth: 16 });
    for (const k of Object.keys(DEFAULT_WEIGHTS) as (keyof Weights)[]) {
      for (const dir of ['up', 'down'] as const) {
        const w = reweight(DEFAULT_WEIGHTS, k, dir)!;
        expect(Object.values(w).reduce((s, x) => s + x, 0), `${k} ${dir}`).toBe(100);
        expect(Object.values(w).every((x) => Number.isInteger(x) && x >= 0)).toBe(true);
        expect(w[k]).toBe(dir === 'up' ? DEFAULT_WEIGHTS[k] * 2 : Math.round(DEFAULT_WEIGHTS[k] / 2));
      }
    }
  });
  it('gives a factor at zero some weight, and refuses to lower a zero', () => {
    const w = { ...DEFAULT_WEIGHTS, brandShare: 0, brandVolume: 40 };
    expect(reweight(w, 'brandShare', 'up')!.brandShare).toBe(10);
    expect(reweight(w, 'brandShare', 'down')).toBeNull();
  });
});

describe('refusals and help on the engine', () => {
  it('refuses with a reason, the closest question, a stable id and grounded constants', async () => {
    const cases: [string, string][] = [
      ['What is our NBRx trend in Ohio?', 'new_rx'],
      ['Show me commercial vs Medicare share', 'payer'],
      ['Forecast Trulicity share for 2026', 'future_year'],
      ["What's the NPI of HCP 7F3A2C?", 'identity'],
      ['What is the adherence of Ozempic patients?', 'patient'],
      ['How is Jardiance doing?', 'other_class'],
      ['What is the net price of Mounjaro?', 'price'],
      ['Approve the new weights', 'unknown'],
    ];
    for (const [q, category] of cases) {
      const { answer: a } = await answer(q, US_TRULICITY);
      expect(a.kind, q).toBe('refusal');
      expect(a.refusal?.category, q).toBe(category);
      expect(a.followUps[0]).toBe(a.refusal?.alternative);
      expect(route(a.refusal!.alternative, US_TRULICITY, engine.meta).kind, a.refusal!.alternative).toBe('answer');
      expect(groundingCheck(a).problems, q).toEqual([]);
      expect(a.sql).toEqual([]);
    }
  });
  it('help answers suggest questions that run', async () => {
    for (const q of ['help', 'asdf', 'What if we change the weights?']) {
      const { answer: a } = await answer(q, OHIO_MOUNJARO);
      expect(a.kind, q).toBe('help');
      expect(a.followUps.length).toBeGreaterThan(0);
      for (const f of a.followUps) expect(route(f, OHIO_MOUNJARO, engine.meta).kind, f).toBe('answer');
      expect(groundingCheck(a).problems).toEqual([]);
    }
  });
});

describe('the grounding check catches what it should', () => {
  it('flags an unlisted number, a wrong value and a wrong source', async () => {
    const { answer: a, trace } = await answer('How concentrated is Ozempic prescribing?', US_TRULICITY);
    expect(groundingCheck(a, trace.grounding).ok).toBe(true);
    expect(groundingCheck({ ...a, narrative: `${a.narrative} About **42** more.` }).ok).toBe(false);
    const wrongValue = { ...a, numbers: a.numbers.map((x, i) => (i === 0 ? { ...x, value: x.value * 2 + 1 } : x)) };
    expect(groundingCheck(wrongValue).ok).toBe(false);
    const wrongSource = { ...a, numbers: a.numbers.map((x, i) => (i === 0 ? { ...x, source: 'data.writers' } : x)) };
    expect(groundingCheck(wrongSource, trace.grounding).problems.length).toBeGreaterThan(0);
  });
  it('reads formatted numbers back', () => {
    expect(rendersAs('31%', 0.3098)).toBe(true);
    expect(rendersAs('7 pts', -0.0712)).toBe(true);
    expect(rendersAs('-7 pts', -0.0712)).toBe(true);
    expect(rendersAs('+7 pts', -0.0712)).toBe(false);
    expect(rendersAs('1,204', 1204)).toBe(true);
    expect(rendersAs('99th', 98.6)).toBe(true);
    expect(rendersAs('0.6%', 0.006)).toBe(true);
    expect(rendersAs('<0.1%', 0.0004)).toBe(true);
    expect(rendersAs('8.7', 8.74)).toBe(true);
    expect(rendersAs('8.7', 8.76)).toBe(false);
  });
  it('outcomes are never problems for real questions', async () => {
    const { trace } = await answer('Is Trulicity gaining or losing share?', US_TRULICITY);
    expect(trace.outcome && isProblem(trace.outcome)).toBe(false);
  });
});
