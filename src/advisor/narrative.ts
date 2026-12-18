/**
 * Narratives: short analyst sentences built only from a skill result. Every number goes through a Quoter
 * (quote.ts), which formats it with the engine's formatters and records it in `numbers` with its source
 * path; this file never computes a number, it only chooses which ones to say and how.
 *
 * Each composer also returns the progress line, the sources line, one next step and up to three follow-up
 * questions. Follow-ups are written to route back to a skill (a router test checks the ones generated over
 * the answer test suite).
 */
import { roundHalfAway } from '../engine/format';
import type { DataMeta, NextStep, Scope, SkillCall, SkillName } from '../engine/types';
import { optStr, type Params } from './params';
import { bold as b, Quoter, type Num } from './quote';
import type {
  ConcentrationData,
  DriftData,
  ExplainScoreData,
  GeoSlippageData,
  LostToData,
  MissedData,
  NewWritersData,
  ShareTrendData,
  SkillResult,
  WhatIfData,
} from './skills';
import { hcpNoun, placeSuffix, stateName } from './skills/common';

export interface Composed {
  /** what ran, without timing ("Compared Trulicity share by state, 2024 against 2023") */
  progress: string;
  narrative: string;
  numbers: Num[];
  sources: string;
  nextStep: NextStep | null;
  followUps: string[];
}

/** Relative changes within 1% read as flat (SPEC 3.4). */
const FLAT = 0.01;

/** A percentile factor at or above this rounds to 100: it reads "top percentile". */
const TOP_PERCENTILE = 99.5;

/** "fell **17%**", "grew **28%**", "held flat" */
function changed(q: Quoter, path: string): string {
  const v = q.get(path);
  if (Math.abs(v) <= FLAT) return 'held flat';
  return `${v > 0 ? 'grew' : 'fell'} ${b(q.rel(path))}`;
}

function noun(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function sourceTitle(meta: DataMeta, key: 'prescriber' | 'geography'): string {
  const fallback = key === 'prescriber' ? 'Medicare Part D Prescribers by Provider and Drug' : 'Medicare Part D Prescribers by Geography and Drug';
  return meta.sources[key]?.title ?? fallback;
}

function prescriberSource(meta: DataMeta, years: string): string {
  return `CMS ${sourceTitle(meta, 'prescriber')}, ${years}; prescriber rows exist only at 11 or more claims.`;
}

function geoSource(meta: DataMeta, years: string): string {
  return `CMS ${sourceTitle(meta, 'geography')}, ${years}; unsuppressed state and national totals.`;
}

/** The call plan scope of a call's territory params. */
function planScope(p: Params): Partial<Scope> {
  const s: Partial<Scope> = { brand: p.brand as number, year: p.year as number };
  const state = optStr(p, 'state');
  const region = optStr(p, 'region');
  const city = optStr(p, 'city');
  const specialty = optStr(p, 'specialty');
  if (region) s.region = region;
  if (state) s.state = state;
  if (city) s.city = city;
  if (specialty) s.specialtyGroup = specialty;
  return s;
}

/** " in Ohio" for follow-ups (cities are dropped: questions name states, not cities). */
function inState(p: Params, meta: DataMeta): string {
  const state = optStr(p, 'state');
  const region = optStr(p, 'region');
  if (state) return ` in ${stateName(meta, state)}`;
  if (region) return ` in the ${region}`;
  return '';
}

// ---------- share_trend ----------

function shareTrend(r: SkillResult<ShareTrendData>, p: Params, meta: DataMeta): Composed {
  const d = r.data;
  const q = new Quoter(d, p);
  const parts: string[] = [];
  if (d.none) {
    parts.push(`${d.brandName} has no Medicare Part D claims ${d.place} from ${q.year('data.from')} to ${q.year('data.year')}.`);
  } else if (d.points.length === 1) {
    parts.push(
      `${d.brandName} first shows up in Part D claims ${d.place} in ${q.year('data.last.year')}, with ${b(q.int('data.last.brandClaims'))} claims, ${b(q.share('data.last.share'))} of GLP-1 claims.`,
    );
  }
  if (d.none || d.points.length === 1) return shareTrendTail(d, q, p, meta, parts);
  parts.push(`${d.brandName} is ${d.direction} share ${d.place}.`);

  const first = `${b(q.share('data.first.share'))} in ${q.year('data.first.year')}${d.launched ? ', its first year with claims,' : ''}`;
  const last = `${b(q.share('data.last.share'))} in ${q.year('data.last.year')}`;
  if (d.points.length <= 2) {
    const verb = d.direction === 'losing' ? 'fell' : d.direction === 'gaining' ? 'rose' : 'went';
    parts.push(`Its share of GLP-1 claims ${verb} from ${first} to ${last}.`);
  } else {
    let path: string;
    if (d.peak.year === d.last.year) path = `rose from ${first} to ${last}`;
    else if (d.peak.year === d.first.year) path = `fell from ${first} to ${last}`;
    else path = `went from ${first} to a peak of ${b(q.share('data.peak.share'))} in ${q.year('data.peak.year')}, and is ${last}`;
    const move = d.direction === 'holding' ? `, about flat in ${q.year('data.year')}` : `, ${d.lastChange < 0 ? 'down' : 'up'} ${b(q.pts('data.lastChange'))} in ${q.year('data.year')} alone`;
    parts.push(`Its share of GLP-1 claims ${path}${move}.`);
  }
  if (d.prev.brandClaims > 0) {
    parts.push(`${d.brandName} claims ${changed(q, 'data.brandGrowth')} in ${q.year('data.year')} while GLP-1 claims ${changed(q, 'data.classGrowth')}.`);
  }
  return shareTrendTail(d, q, p, meta, parts);
}

/** The competitor sentence, follow-ups and next step of a share trend. */
function shareTrendTail(d: ShareTrendData, q: Quoter, p: Params, meta: DataMeta, parts: string[]): Composed {
  if (d.vs) {
    const vsMove = Math.abs(d.vs.lastChange) < 0.005 ? `flat in ${q.year('data.year')}` : `${d.vs.lastChange < 0 ? 'down' : 'up'} ${b(q.pts('data.vs.lastChange'))} in ${q.year('data.year')}`;
    parts.push(`${d.vs.name} went from ${b(q.share('data.vs.first'))} to ${b(q.share('data.vs.last'))} over the same years, ${vsMove}.`);
  } else if (d.topGainer) {
    // topGainer is the best of the other brands; when the asked brand gained more, say so rather than "gained most"
    const gain = `up ${b(q.pts('data.topGainer.change'))} to ${b(q.share('data.topGainer.share'))}`;
    parts.push(
      d.points.length > 1 && d.lastChange > d.topGainer.change
        ? `No other brand gained as much in ${q.year('data.year')}: ${d.topGainer.name} came next, ${gain}.`
        : `Among other brands, ${d.topGainer.name} gained most in ${q.year('data.year')}, ${gain}.`,
    );
  }

  const where = inState(p, meta);
  const rival = d.topGainer ? `Is ${d.topGainer.name} gaining or losing share${where}?` : `Which high value HCPs are we missing${where}?`;
  // a new or growing brand gets questions about adoption; a falling one about losses
  const growing = d.direction === 'gaining' || d.points.length <= 1;
  const followUps = growing
    ? [`Who started writing ${d.brandName}${where}?`, `How concentrated is ${d.brandName} prescribing${where}?`, rival]
    : [
        `Where did the ${d.brandName} prescribers we lost${where} go?`,
        optStr(p, 'state') ? `Why did ${d.brandName} slip${where}?` : `Which states slipped for ${d.brandName} in ${d.year}, and why?`,
        rival,
      ];
  const segment = growing ? 'new_writer' : 'switch_out';
  return {
    progress: `Compared ${d.brandName}'s share of GLP-1 claims ${d.place}, ${d.from === d.year ? d.year : `${d.from} to ${d.year}`}`,
    narrative: parts.join(' '),
    numbers: q.numbers,
    sources: geoSource(meta, d.from === d.year ? `${d.year}` : `${d.from} to ${d.year}`),
    nextStep: {
      label: segment === 'new_writer' ? 'Open the new writers in the call plan' : 'Open the switch outs in the call plan',
      action: { type: 'open_call_plan', scope: planScope(p), segments: [segment] },
    },
    followUps,
  };
}

// ---------- lost_to ----------

function lostTo(r: SkillResult<LostToData>, p: Params, meta: DataMeta): Composed {
  const d = r.data;
  const q = new Quoter(d, p);
  const where = placeSuffix(p, meta);
  const who = `${d.specialty ? `${d.specialty} ` : ''}${noun(d.decliners, 'prescriber', 'prescribers')}${where}`;
  const parts: string[] = [];
  if (d.decliners === 0) {
    parts.push(`No ${d.specialty ? `${d.specialty} ` : ''}prescribers${where} wrote less ${d.brandName} in ${q.year('data.year')} than in ${q.year('data.prior')}.`);
  } else {
    parts.push(
      `${b(q.int('data.decliners'))} ${who} wrote less ${d.brandName} in ${q.year('data.year')} than in ${q.year('data.prior')}, ${b(q.int('data.lost'))} fewer claims; ${b(q.int('data.lapsedHcps'))} of them fell below ${q.constant('floor')} claims.`,
    );
    if (d.top) {
      // whole percents that add up to 100: top, second, the other competitors, unmatched (skills/lost_to.ts shown)
      const named: string[] = [];
      if (d.second && d.shown.second > 0) named.push(`${d.second.name} ${b(q.share('data.shown.second'))}`);
      if (d.shown.others > 0) named.push(`the other competitors ${b(q.share('data.shown.others'))}`);
      const rest = named.length === 2 ? `, ${named[0]} and ${named[1]}` : named.length === 1 ? ` and ${named[0]}` : '';
      parts.push(`Gains by ${d.top.name} at the same prescribers match ${b(q.share('data.shown.top'))} of that drop${rest}; ${b(q.share('data.shown.unmatched'))} is matched by no competitor gain.`);
      parts.push(`${d.top.name} grew at ${b(q.int('data.top.hcpsGained'))} of these prescribers.`);
      if (d.vs && d.vs.id !== d.top.id && d.vs.id !== d.second?.id) {
        parts.push(`${d.vs.name} gains match ${b(q.share('data.vs.matchedShare'))}.`);
      }
    } else {
      parts.push('No competitor grew at these prescribers, so none of the drop is matched by a competitor gain.');
    }
  }
  const area = inState(p, meta);
  const followUps = [
    d.top ? `Is ${d.brandName} losing share to ${d.top.name}${area}?` : `Is ${d.brandName} gaining or losing share${area}?`,
    `Which states slipped for ${d.brandName} in ${d.year}, and why?`,
    `Which high value HCPs are we missing${area}?`,
  ];
  return {
    progress: `Matched ${d.brandName} losses against competitor gains at the same prescribers ${d.place}, ${d.year} against ${d.prior}`,
    narrative: parts.join(' '),
    numbers: q.numbers,
    sources: prescriberSource(meta, `${d.prior} and ${d.year}`),
    nextStep: { label: 'Open the switch outs in the call plan', action: { type: 'open_call_plan', scope: planScope(p), segments: ['switch_out'] } },
    followUps,
  };
}

// ---------- geo_slippage ----------

/** The why of one state: brand against class claims, then where the brand's claims went. */
function stateWhy(q: Quoter, d: GeoSlippageData, path: string, s: NonNullable<GeoSlippageData['focus']>): string[] {
  const out: string[] = [];
  out.push(`In ${s.name}, ${d.brandName} claims ${changed(q, `${path}.brandGrowth`)} while GLP-1 claims ${changed(q, `${path}.classGrowth`)}.`);
  if (s.lost > 0) {
    // the loss in two parts that add up: prescribers who wrote less, and prescribers who fell under the floor
    const shrink = s.shrinkLost > 0 ? `Prescribers who wrote less ${d.brandName} cut ${b(q.int(`${path}.shrinkLost`))} claims` : '';
    const who = `${b(q.int(`${path}.lapsedHcps`))} ${shrink ? '' : `${noun(s.lapsedHcps, 'prescriber', 'prescribers')} `}who fell below ${q.constant('floor')} claims ${noun(s.lapsedHcps, 'accounts', 'account')} for`;
    const lapsed = s.lapsedLost > 0 ? `${who} ${shrink ? 'another ' : ''}${b(q.int(`${path}.lapsedLost`))}${shrink ? '' : ' lost claims'}` : '';
    out.push(shrink && lapsed ? `${shrink}, and ${lapsed}.` : `${shrink || lapsed}.`);
    if (s.competitorChange > 0) out.push(`Competitors gained ${b(q.int(`${path}.competitorChange`))} claims at those same prescribers.`);
  }
  if (s.topGainer && s.topGainer.ds > 0) {
    // the top gainer among the other brands; when this brand rose more, say so rather than "gained most"
    const gain = `up ${b(q.pts(`${path}.topGainer.ds`))} to ${b(q.share(`${path}.topGainer.s1`))}`;
    if (s.ds > s.topGainer.ds) out.push(`No other brand gained as much share there: ${s.topGainer.name} came next, ${gain}.`);
    else out.push(`${s.ds > 0 ? 'Among other brands, ' : ''}${s.topGainer.name} gained most share there, ${gain}.`);
  }
  return out;
}

/**
 * "fell from **28.4%** to **14.8%** in 2024, down **13.6 pts**": the shares and the change as skills/common.ts
 * shareMove rounded them, so the change is the difference of the shares printed.
 */
function moveText(q: Quoter, path: string, s: NonNullable<GeoSlippageData['focus']>, inYear: string): string {
  const m = s.move;
  const verb = m.ds < 0 ? 'fell' : m.ds > 0 ? 'rose' : 'went';
  const by = m.ds === 0 ? 'unchanged' : `${m.ds < 0 ? 'down' : 'up'} ${b(q.ptsAt(`${path}.move.ds`, m.decimals))}`;
  return `${verb} from ${b(q.shareAt(`${path}.move.s0`, m.decimals))} to ${b(q.shareAt(`${path}.move.s1`, m.decimals))}${inYear}, ${by}`;
}

/** The national move next to a state's, at the state's precision: "against 12.8 pts nationally". */
function nationalText(q: Quoter, d: GeoSlippageData, s: NonNullable<GeoSlippageData['focus']>): string {
  const dec = s.move.decimals;
  const nd = d.national.ds;
  if (roundHalfAway(Math.abs(nd) * 100, dec ?? 1) === 0) return ' while it held flat nationally';
  const pts = b(q.ptsAt('data.national.ds', dec));
  if (Math.sign(nd) === Math.sign(s.move.ds)) return ` against ${pts} nationally`;
  return ` while it ${nd < 0 ? 'fell' : 'rose'} ${pts} nationally`;
}

function geoSlippage(r: SkillResult<GeoSlippageData>, p: Params, meta: DataMeta): Composed {
  const d = r.data;
  const q = new Quoter(d, p);
  const parts: string[] = [];
  let target: { code: string; name: string } | null = null;
  const regionText = d.region ? ` of the ${d.region}` : '';
  if (d.focus) {
    const f = d.focus;
    target = f;
    const rank = f.ds < 0 && f.rank > 0 ? `, the ${b(q.ordinal('data.focus.rank'))} largest drop of ${b(q.int('data.compared'))} states` : '';
    parts.push(`${d.brandName} share in ${f.name} ${moveText(q, 'data.focus', f, ` in ${q.year('data.year')}`)}${nationalText(q, d, f)}${rank}.`);
    parts.push(...stateWhy(q, d, 'data.focus', f));
  } else if (d.slipped === 0) {
    parts.push(`${d.brandName} share rose or held in all ${b(q.int('data.compared'))} states${regionText} in ${q.year('data.year')}; none slipped.`);
  } else {
    const worse = d.national.ds < 0 && d.worseThanNational > 0 ? `, and ${b(q.int('data.worseThanNational'))} fell more than the national drop of ${b(q.pts('data.national.ds'))}` : '';
    const count = d.slipped === d.compared ? `all ${b(q.int('data.compared'))}` : `${b(q.int('data.slipped'))} of ${b(q.int('data.compared'))}`;
    parts.push(`${d.brandName} share fell in ${count} states${regionText} in ${q.year('data.year')}${worse}.`);
    const [w0, w1, w2] = d.worst;
    if (w0) {
      target = w0;
      // the next states at the same precision as the first, so "fell most" reads true
      const dec = w0.move.decimals;
      const next = w1 ? `, then ${w1.name} (down ${b(q.ptsAt('data.worst[1].ds', dec))})${w2 ? ` and ${w2.name} (down ${b(q.ptsAt('data.worst[2].ds', dec))})` : ''}` : '';
      parts.push(`${w0.name} ${moveText(q, 'data.worst[0]', w0, '').replace(/^fell/, 'fell most,')}${next}.`);
      parts.push(...stateWhy(q, d, 'data.worst[0]', w0));
    }
  }
  const followUps = target
    ? [`Where did the ${d.brandName} prescribers we lost in ${target.name} go?`, `Who started writing ${d.brandName} in ${target.name}?`, `Is ${d.brandName} gaining or losing share in ${target.name}?`]
    : [`Is ${d.brandName} gaining or losing share?`, `Who started writing ${d.brandName}?`, `How concentrated is ${d.brandName} prescribing?`];
  return {
    progress: d.focus
      ? `Compared ${d.brandName} share in ${d.focus.name} with the other states, ${d.year} against ${d.prior}, and split the change by prescriber`
      : `Ranked ${d.compared} states by ${d.brandName} share change, ${d.year} against ${d.prior}, and split the worst by prescriber`,
    narrative: parts.join(' '),
    numbers: q.numbers,
    sources: `${geoSource(meta, `${d.prior} and ${d.year}`)} ${prescriberSource(meta, `${d.prior} and ${d.year}`)}`,
    nextStep: target
      ? { label: `Open the ${target.name} call plan`, action: { type: 'open_call_plan', scope: { brand: d.brand, year: d.year, state: target.code } } }
      : null,
    followUps,
  };
}

// ---------- explain_score ----------

/** Why a segment raises the rank (SPEC 3.3), as the subject of "adds 1.5". */
const BOOST_PHRASE: Partial<Record<string, string>> = {
  switch_out: 'switch out risk',
  new_writer: 'being a new writer',
  untapped: 'untapped GLP-1 volume',
  shrinker: 'share loss',
  lapsed: 'a lapse at high GLP-1 volume',
  switch_in: 'share won from a competitor',
  grower: 'share growth',
};

function explainScore(r: SkillResult<ExplainScoreData>, p: Params, meta: DataMeta): Composed {
  const d = r.data;
  const q = new Quoter(d, p);
  const parts: string[] = [];
  parts.push(`HCP ${d.pid} (${d.specialty}, ${d.city}, ${d.state}) scores ${b(q.score('data.score'))} for ${d.brandName} in ${q.year('data.year')}, tier ${d.tier}.`);
  const factorText = (i: number) => {
    const f = d.factors[i]!;
    // a percentile that rounds to 100 (cume_dist of the top value is 1) reads "top percentile", never "100th"
    const rank = f.value >= TOP_PERCENTILE ? 'top percentile' : `${q.percentile(`data.factors[${i}].value`)} percentile`;
    const detail = f.percentile ? rank : `${q.share('data.s1')} of its GLP-1 claims`;
    return `${f.phrase}, ${b(q.score(`data.factors[${i}].contribution`))} points (${detail})`;
  };
  if (d.factors.length >= 2) parts.push(`The largest parts are ${factorText(0)}, and ${factorText(1)}.`);
  if (d.rank > 0) {
    const boost = d.boost > 0 ? `: ${BOOST_PHRASE[d.segment] ?? d.boostReason} adds ${b(q.plain('data.boost'))}` : '';
    parts.push(`It ranks ${b(q.ordinal('data.rank'))} of ${b(q.int('data.planSize'))} ${d.place} by priority${boost}.`);
  } else {
    parts.push(`It is not in the call plan ${d.place}.`);
  }
  const home = ` in ${stateName(meta, d.state)}`;
  return {
    progress: `Took apart HCP ${d.pid}'s ${d.brandName} score for ${d.year} and found its rank ${d.place}`,
    narrative: parts.join(' '),
    numbers: q.numbers,
    sources: prescriberSource(meta, `${d.year - 1} and ${d.year}`),
    nextStep: { label: `Open HCP ${d.pid}`, action: { type: 'open_hcp', hcpId: d.hcpId } },
    followUps: [`Which high value HCPs are we missing${home}?`, `Who started writing ${d.brandName}${home}?`, 'What if we weight GLP-1 growth more heavily?'],
  };
}

// ---------- what_if ----------

function whatIf(r: SkillResult<WhatIfData>, p: Params, meta: DataMeta): Composed {
  const d = r.data;
  const q = new Quoter(d, p);
  const parts: string[] = [];
  const verb = d.fromWeight === 0 ? 'Giving' : d.direction === 'up' ? 'Doubling' : 'Halving';
  const range = d.fromWeight === 0 ? `${b(q.share('data.toWeight'))} of the score` : `from ${b(q.share('data.fromWeight'))} to ${b(q.share('data.toWeight'))} of the score`;
  parts.push(
    `${verb} ${d.factorPhrase} ${range}, with the other weights scaled to keep the total at ${q.constant('weightTotal')}, moves ${b(q.int('data.up'))} of the ${b(q.int('data.total'))} ${hcpNoun(p)} scored ${d.place} up a tier and ${b(q.int('data.down'))} down; ${b(q.share('data.sameShare'))} keep their tier.`,
  );
  const tierVerb = d.tierAAfter > d.tierABefore ? 'grows' : d.tierAAfter < d.tierABefore ? 'shrinks' : 'stays';
  parts.push(`Tier A ${tierVerb} from ${b(q.int('data.tierABefore'))} to ${b(q.int('data.tierAAfter'))} HCPs.`);
  const m = d.riser ?? d.faller;
  if (m) {
    const which = d.riser ? 'data.riser' : 'data.faller';
    const who = d.riser ? (m.tierTo === 'A' ? 'riser into tier A' : 'riser to change tier') : m.tierFrom === 'A' ? 'faller out of tier A' : 'faller to change tier';
    parts.push(
      `The biggest ${who} is HCP ${m.pid} (${m.specialty}, ${m.city}, ${m.state}), from ${b(q.score(`${which}.scoreFrom`))} to ${b(q.score(`${which}.scoreTo`))} (${m.tierFrom} to ${m.tierTo}).`,
    );
  }
  const opposite = d.direction === 'up' ? 'less' : 'more heavily';
  return {
    progress: `Rescored ${d.brandName} HCPs ${d.place} for ${d.year} with ${d.factorPhrase} weighted ${d.direction === 'up' ? 'up' : 'down'}, and compared tiers`,
    narrative: parts.join(' '),
    numbers: q.numbers,
    sources: prescriberSource(meta, `${d.year - 1} and ${d.year}`),
    nextStep: { label: 'Send this weight change for approval', action: { type: 'send_for_approval', from: d.from, to: d.to } },
    followUps: [
      `What if we weight ${d.factorPhrase} ${opposite}?`,
      `Which high value HCPs are we missing${inState(p, meta)}?`,
      m ? `Why does HCP ${m.pid} have the score it has?` : 'What if competitor volume counted for more?',
    ],
  };
}

// ---------- new_writers ----------

function newWriters(r: SkillResult<NewWritersData>, p: Params, meta: DataMeta): Composed {
  const d = r.data;
  const q = new Quoter(d, p);
  const parts: string[] = [];
  if (d.count === 0) {
    parts.push(`No ${d.who} started writing ${d.brandName} in ${q.year('data.year')}.`);
  } else {
    const there = d.place === 'nationally' ? '' : ' there';
    parts.push(`${b(q.int('data.count'))} ${d.who} started writing ${d.brandName} in ${q.year('data.year')}, ${b(q.share('data.writerShare'))} of its ${b(q.int('data.writers'))} writers${there}.`);
    parts.push(`Together they wrote ${b(q.int('data.claims'))} claims, ${b(q.share('data.claimShare'))} of ${d.brandName}'s total${there}.`);
    if (d.topSpecialty && !optStr(p, 'specialty') && d.bySpecialty.length > 1) {
      parts.push(`${d.topSpecialty.group} leads with ${b(q.int('data.topSpecialty.hcps'))} of them.`);
    }
    if (d.first) {
      parts.push(`The largest is HCP ${d.first.pid}, ${d.first.specialty} in ${d.first.city}, ${d.first.state}, with ${b(q.int('data.first.b1'))} claims.`);
    }
  }
  const area = inState(p, meta);
  return {
    progress: `Listed ${d.brandName} new writers ${d.place}, ${d.year} against ${d.prior}`,
    narrative: parts.join(' '),
    numbers: q.numbers,
    sources: prescriberSource(meta, `${d.prior} and ${d.year}`),
    nextStep: { label: 'Open the new writers in the call plan', action: { type: 'open_call_plan', scope: planScope(p), segments: ['new_writer'] } },
    followUps: [
      `Is ${d.brandName} gaining or losing share${area}?`,
      `Which high value HCPs are we missing${area}?`,
      d.first ? `Why does HCP ${d.first.pid} have the score it has?` : `Where did the ${d.brandName} prescribers we lost go?`,
    ],
  };
}

// ---------- missed ----------

function missed(r: SkillResult<MissedData>, p: Params, meta: DataMeta): Composed {
  const d = r.data;
  const q = new Quoter(d, p);
  const parts: string[] = [];
  const where = placeSuffix(p, meta);
  const hcps = hcpNoun(p);
  const list = () => `the ${q.year('data.baseYear')} list (deciles ${q.int('data.minDecile')} to ${q.constant('topDecile')})`;
  if (d.tierA === 0) {
    parts.push(`No ${hcps}${where} are tier A for ${d.brandName} in ${q.year('data.year')} with the current weights, so none can be missing.`);
  } else if (d.missing === 0) {
    parts.push(`All ${b(q.int('data.tierA'))} tier A ${hcps}${where} for ${d.brandName} in ${q.year('data.year')} are on ${list()}.`);
  } else {
    parts.push(
      `${b(q.int('data.missing'))} of the ${b(q.int('data.tierA'))} tier A ${hcps}${where} for ${d.brandName} in ${q.year('data.year')} (${b(q.share('data.missingShare'))}) are not on ${list()}.`,
    );
    parts.push(
      `They wrote ${b(q.int('data.missingClaims'))} ${d.brandName} claims in ${q.year('data.year')}, ${b(q.share('data.missingClaimShare'))} of the total, and ${b(q.int('data.noBaseClaims'))} of them had no visible ${d.brandName} claims in ${q.year('data.baseYear')}.`,
    );
    if (d.first) parts.push(`The highest scoring is HCP ${d.first.pid} (${d.first.specialty}, ${d.first.city}, ${d.first.state}) at ${b(q.score('data.first.score'))}.`);
  }
  const area = inState(p, meta);
  return {
    progress: `Scored ${d.brandName} HCPs ${d.place} for ${d.year} and checked tier A against the ${d.baseYear} decile list`,
    narrative: parts.join(' '),
    numbers: q.numbers,
    sources: prescriberSource(meta, `${d.baseYear} to ${d.year}`),
    nextStep: { label: 'Review them in Drift and add them to the list', action: { type: 'open_drift', list: { kind: 'deciles', baseYear: d.baseYear, minDecile: d.minDecile } } },
    followUps: [
      `How stale is our ${d.baseYear} target list?`,
      d.first ? `Why does HCP ${d.first.pid} have the score it has?` : `Who started writing ${d.brandName}${area}?`,
      `Who started writing ${d.brandName}${area}?`,
    ].filter((x, i, a) => a.indexOf(x) === i),
  };
}

// ---------- concentration ----------

/** Below this many writers, deciles describe a handful of people; the answer says so instead. */
const MIN_DECILE_WRITERS = 30;

function concentration(r: SkillResult<ConcentrationData>, p: Params, meta: DataMeta): Composed {
  const d = r.data;
  const q = new Quoter(d, p);
  const where = placeSuffix(p, meta);
  const specialty = optStr(p, 'specialty');
  const among = specialty ? ` among ${specialty} HCPs` : '';
  const parts: string[] = [];
  if (d.writers === 0) {
    parts.push(`No ${hcpNoun(p)}${where} wrote ${d.brandName} at ${q.constant('floor')} or more claims in ${q.year('data.year')}.`);
  } else if (d.writers < MIN_DECILE_WRITERS) {
    parts.push(
      `Only ${b(q.int('data.writers'))} ${noun(d.writers, 'HCP', 'HCPs')}${among}${where} wrote ${d.brandName} at ${q.constant('floor')} or more claims in ${q.year('data.year')}, too few for volume deciles to say much.`,
    );
  } else {
    // writers are counted in percent ("the busiest 10% of writers"), claims in deciles ("the top volume decile")
    parts.push(
      `${d.brandName} prescribing${among}${where} is ${d.verdict}: ${b(q.int('data.halfHcps'))} of its ${b(q.int('data.writers'))} writers (${b(q.share('data.halfShare'))}) wrote half of its ${q.year('data.year')} claims, and the busiest ${b(q.share('data.top10Cut'))} of writers, ${b(q.int('data.top10Count'))} HCPs, wrote ${b(q.share('data.top10Share'))}.`,
    );
    parts.push(`The top volume decile, the first tenth of claims, came from just ${b(q.int('data.top.hcps'))} HCPs (${b(q.share('data.topShare'))} of writers), each with at least ${b(q.int('data.top.minClaims'))} claims.`);
    const range = d.bottom.minClaims === d.bottom.maxClaims ? `${q.int('data.bottom.minClaims')} claims each` : `${q.int('data.bottom.minClaims')} to ${q.int('data.bottom.maxClaims')} claims each`;
    parts.push(`The bottom decile came from ${b(q.int('data.bottom.hcps'))} writers (${b(q.share('data.bottomShare'))}), with ${range}.`);
  }
  const area = inState(p, meta);
  return {
    progress: `Cut ${d.brandName} ${d.year} claims ${d.place} into cumulative volume deciles`,
    narrative: parts.join(' '),
    numbers: q.numbers,
    sources: prescriberSource(meta, `${d.year}`),
    nextStep: { label: 'No action needed: this describes how prescribing is spread', action: { type: 'none' } },
    followUps: [`How stale is our ${Math.max(Math.min(...meta.years), d.year - 2)} target list?`, `Which high value HCPs are we missing${area}?`, `Is ${d.brandName} gaining or losing share${area}?`],
  };
}

// ---------- drift ----------

function drift(r: SkillResult<DriftData>, p: Params, meta: DataMeta): Composed {
  const d = r.data;
  const q = new Quoter(d, p);
  const where = placeSuffix(p, meta);
  const parts: string[] = [];
  parts.push(
    `A ${d.brandName} list built on ${q.year('data.baseYear')} (deciles ${q.int('data.minDecile')} to ${q.constant('topDecile')}, ${b(q.int('data.listSize'))} ${hcpNoun(p)}${where}) keeps ${b(q.share('data.keptShare'))} of its HCPs in ${q.year('data.year')}: ${b(q.int('data.kept'))} are still on it, ${b(q.int('data.fellOut'))} fell out and ${b(q.int('data.lapsed'))} fell below ${q.constant('floor')} claims.`,
  );
  parts.push(
    `It holds ${b(q.share('data.listCapture'))} of ${d.brandName}'s ${q.year('data.year')} volume, against ${b(q.share('data.currentCapture'))} for a list rebuilt on ${q.year('data.year')}, and misses ${b(q.int('data.missingCurrent'))} current top writers, ${b(q.int('data.missingTierA'))} of them tier A.`,
  );
  if (d.topWentTo) parts.push(`Where its members wrote less ${d.brandName}, ${d.topWentTo.name} grew most, by ${b(q.int('data.topWentTo.change'))} claims.`);
  const first = Math.min(...meta.years);
  const other = d.baseYear > first ? d.baseYear - 1 : d.baseYear + 1;
  return {
    progress: `Rebuilt the ${d.baseYear} ${d.brandName} decile list ${d.place} and compared it with ${d.year}`,
    narrative: parts.join(' '),
    numbers: q.numbers,
    sources: prescriberSource(meta, `${first} to ${d.year}`),
    nextStep: { label: `Open Drift for the ${d.baseYear} list`, action: { type: 'open_drift', list: { kind: 'deciles', baseYear: d.baseYear, minDecile: d.minDecile } } },
    followUps: other < d.year
      ? [`Which high value HCPs are we missing from our ${d.baseYear} list?`, `How stale is our ${other} target list?`, `Where did the ${d.brandName} prescribers we lost go?`]
      : [`Which high value HCPs are we missing from our ${d.baseYear} list?`, `Where did the ${d.brandName} prescribers we lost go?`],
  };
}

// ---------- dispatch ----------

const COMPOSERS: Record<SkillName, (r: SkillResult<never>, p: Params, meta: DataMeta) => Composed> = {
  share_trend: shareTrend,
  lost_to: lostTo,
  geo_slippage: geoSlippage,
  explain_score: explainScore,
  what_if: whatIf,
  new_writers: newWriters,
  missed,
  concentration,
  drift,
};

export function compose(call: SkillCall, result: SkillResult<unknown>, meta: DataMeta): Composed {
  return COMPOSERS[call.skill](result as SkillResult<never>, call.params, meta);
}
