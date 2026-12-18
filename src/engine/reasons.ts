/**
 * "Why see this HCP?" (SPEC 3.4): one reason per HCP, generated only from the row's numbers.
 *
 * Every number goes into the text through a `Slots` helper that formats it and records it as a fact
 * at the same time, so `facts` always holds every number in the text (tests check this over every HCP
 * of several brand-years).
 */
import { type FactUnit, fmtChanged, fmtFact, fmtSignedPts, isFlat, relChange } from './format';
import { REPORTING_FLOOR, SEGMENT_KIND } from './model';
import type { DataMeta, HcpFeatures, Reason } from './types';

export interface ReasonContext {
  /** product_id of the brand B */
  brand: number;
  brandName: string;
  /** analysis year Y */
  year: number;
  productName: (productId: number) => string;
  stateName: (code: string) => string;
}

export function reasonContext(meta: DataMeta, brand: number, year: number): ReasonContext {
  const products = new Map(meta.products.map((p) => [p.id, p.name]));
  const states = new Map(meta.states.map((s) => [s.code, s.name]));
  return {
    brand,
    brandName: products.get(brand) ?? 'the brand',
    year,
    productName: (id) => products.get(id) ?? 'another product',
    stateName: (code) => states.get(code) ?? code,
  };
}

/** Formats numbers for the text and records each one as a fact. */
class Slots {
  readonly facts: Reason['facts'] = [];

  put(label: string, value: number, unit: FactUnit): string {
    this.facts.push({ label, value, unit });
    return fmtFact(unit, value);
  }
  claims(label: string, value: number): string {
    return this.put(label, value, 'claims');
  }
  share(label: string, value: number): string {
    return this.put(label, value, 'share');
  }
  /** size of a share change, "6 pts" */
  pts(label: string, value: number): string {
    return this.put(label, value, 'pts');
  }
  /** signed share change, "+6 pts" */
  signedPts(label: string, value: number): string {
    this.facts.push({ label, value, unit: 'pts' });
    return fmtSignedPts(value);
  }
  year(label: string, value: number): string {
    return this.put(label, value, 'year');
  }
  /** "grew 12%", "fell 4.2%" or "held flat"; records the change unless it is flat */
  changed(label: string, from: number, to: number): string {
    const r = relChange(from, to);
    if (r !== null && !isFlat(r)) this.facts.push({ label, value: r, unit: 'pct' });
    return fmtChanged(from, to);
  }
}

/**
 * Share of current writers with more GLP-1 claims than this HCP, rounded up to what the text prints
 * (whole percent from 1%, tenths below, at least 0.1%), so "top x%" never overstates the rank.
 */
export function topShareNationally(classVolumePct: number): number {
  const above = Math.max(0, 1 - classVolumePct) * 100;
  // 1e-9 absorbs float noise such as (1 - 0.87) * 100 = 13.000000000000002
  const roundedUp = above >= 1 ? Math.ceil(above - 1e-9) : Math.ceil(above * 10 - 1e-9) / 10;
  return Math.max(roundedUp, 0.1) / 100;
}

export function reasonFor(row: HcpFeatures, ctx: ReasonContext): Reason {
  const s = new Slots();
  const B = ctx.brandName;
  const P = ctx.year - 1;
  const kind = SEGMENT_KIND[row.segment];
  const done = (title: string, text: string): Reason => ({ kind, title, text, facts: s.facts });

  switch (row.segment) {
    case 'switch_out': {
      const comp = ctx.productName(row.topGainer ?? -1);
      return done(
        `Switching to ${comp}`,
        `${B} fell from ${s.claims(`${B} claims ${P}`, row.b0)} to ${s.claims(`${B} claims ${ctx.year}`, row.b1)} claims ` +
          `while ${comp} rose from ${s.claims(`${comp} claims ${P}`, row.topGainerK0)} to ${s.claims(`${comp} claims ${ctx.year}`, row.topGainerK1)}. ` +
          `${B} share of this HCP's GLP-1 claims fell ${s.pts('share change', row.ds)} to ${s.share(`${B} share ${ctx.year}`, row.s1)}.`,
      );
    }
    case 'switch_in': {
      const comp = ctx.productName(row.topLoser ?? -1);
      return done(
        `Winning from ${comp}`,
        `${B} rose from ${s.claims(`${B} claims ${P}`, row.b0)} to ${s.claims(`${B} claims ${ctx.year}`, row.b1)} claims ` +
          `as ${comp} fell from ${s.claims(`${comp} claims ${P}`, row.topLoserK0)} to ${s.claims(`${comp} claims ${ctx.year}`, row.topLoserK1)}. ` +
          `Share up ${s.pts('share change', row.ds)} to ${s.share(`${B} share ${ctx.year}`, row.s1)}.`,
      );
    }
    case 'grower':
    case 'shrinker': {
      const up = row.segment === 'grower';
      return done(
        up ? 'Gaining share' : 'Losing share',
        `${B} share ${up ? 'up' : 'down'} ${s.pts('share change', row.ds)} to ${s.share(`${B} share ${ctx.year}`, row.s1)} ` +
          `(${s.claims(`${B} claims ${P}`, row.b0)} to ${s.claims(`${B} claims ${ctx.year}`, row.b1)} claims) ` +
          `while this HCP's GLP-1 claims ${s.changed('GLP-1 claims change', row.c0, row.c1)}.`,
      );
    }
    case 'new_writer': {
      const level = row.newWriterLevel ? `, ${row.newWriterLevel.toLowerCase()} among new ${B} writers in ${ctx.stateName(row.state)}` : '';
      return done(
        `New ${B} writer`,
        `Started writing ${B} in ${s.year('year', ctx.year)} with ${s.claims(`${B} claims ${ctx.year}`, row.b1)} claims${level}.`,
      );
    }
    case 'lapsed': {
      const floor = s.claims('reporting floor', REPORTING_FLOOR);
      const after = `${B} fell under ${floor} claims after ${s.claims(`${B} claims ${P}`, row.b0)} in ${s.year('prior year', P)}`;
      return done(
        `${B} below the reporting floor`,
        row.c1 > 0
          ? `${after}, while this HCP wrote ${s.claims(`GLP-1 claims ${ctx.year}`, row.c1)} GLP-1 claims in ${s.year('year', ctx.year)}.`
          : `${after}, and no GLP-1 product reached the floor at this HCP in ${s.year('year', ctx.year)}.`,
      );
    }
    case 'untapped': {
      const lead =
        row.leadProduct === null
          ? ''
          : ` ${ctx.productName(row.leadProduct)} leads with ${s.share(`${ctx.productName(row.leadProduct)} share ${ctx.year}`, row.leadShare)}.`;
      return done(
        `Large GLP-1 writer, no ${B}`,
        `Writes ${s.claims(`GLP-1 claims ${ctx.year}`, row.c1)} GLP-1 claims a year ` +
          `(top ${s.share('share of GLP-1 writers with more claims', topShareNationally(row.classVolumePct))} nationally) and none are ${B}.${lead}`,
      );
    }
    case 'steady':
      return done(
        'Steady',
        `${B} steady at ${s.claims(`${B} claims ${ctx.year}`, row.b1)} claims, ${s.share(`${B} share ${ctx.year}`, row.s1)} ` +
          `of this HCP's GLP-1 claims (${s.signedPts('share change', row.ds)}).`,
      );
    case 'non_writer':
      return done(
        `No ${B} claims`,
        row.c1 > 0
          ? `Wrote ${s.claims(`GLP-1 claims ${ctx.year}`, row.c1)} GLP-1 claims in ${s.year('year', ctx.year)}, none of them ${B}.`
          : `No GLP-1 claims reported in ${s.year('year', ctx.year)}.`,
      );
  }
}
