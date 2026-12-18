/**
 * Quoting numbers into a narrative. A Quoter reads a number from the skill result by path, formats it with
 * the engine's formatters (SPEC 3.4), and records { text, value, source } so the answer lists every number it
 * shows and where it came from. Narratives never format a number any other way, which is what makes the
 * grounding check (grounding.ts) pass by construction and fail loudly when someone takes a shortcut.
 *
 * Paths: "data.worst[0].s1" reads result.data.worst[0].s1; "params.year" reads the call's params;
 * "const.floor" reads the named constants below.
 */
import { fmtInt, fmtOrdinal, fmtPts, fmtRelChange, fmtScore, fmtShare, fmtSignedPts, roundHalfAway } from '../engine/format';
import { REPORTING_FLOOR } from '../engine/model';
import type { Answer } from '../engine/types';

/** Constants a narrative may quote, each with a name the grounding check can resolve. */
export const CONSTANTS = {
  /** CMS suppresses prescriber x drug cells under 11 claims */
  floor: REPORTING_FLOOR,
  /** score weights always add up to 100 */
  weightTotal: 100,
  /** deciles run 1 to 10 */
  topDecile: 10,
  /** the usual target list keeps deciles 6 to 10: the writers behind half the volume (SPEC 3.5) */
  targetMinDecile: 6,
  /** a pid has 6 characters */
  pidLength: 6,
  /** products in the GLP-1/GIP class */
  products: 14,
  /** share of Medicare beneficiaries in Part D (SPEC 2 caveats), as a fraction */
  partDShare: 0.8,
} as const;

export type Num = Answer['numbers'][number];

export function bold(s: string): string {
  return `**${s}**`;
}

/** Read a dotted path with [i] indexes ("data.worst[0].s1") from an object. */
export function readPath(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const part of path.split('.')) {
    const m = /^([^[\]]+)((?:\[\d+\])*)$/.exec(part);
    if (!m) return undefined;
    cur = (cur as Record<string, unknown> | undefined)?.[m[1]!];
    for (const idx of m[2]!.match(/\d+/g) ?? []) cur = (cur as unknown[] | undefined)?.[Number(idx)];
  }
  return cur;
}

export class Quoter {
  readonly numbers: Num[] = [];
  private readonly root: { data: unknown; params: unknown; const: typeof CONSTANTS };

  constructor(data: unknown, params: unknown = {}) {
    this.root = { data, params, const: CONSTANTS };
  }

  /** The raw number at `path`; throws when it is missing or not finite, so a template typo fails tests. */
  get(path: string): number {
    const v = readPath(this.root, path);
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`quote: ${path} is not a finite number (${String(v)})`);
    return v;
  }

  private put(path: string, text: string): string {
    this.numbers.push({ text, value: this.get(path), source: path });
    return text;
  }

  /** 1,204 */
  int(path: string): string {
    return this.put(path, fmtInt(this.get(path)));
  }
  /** a fraction as a share: 0.31 -> 31%, 0.006 -> 0.6% */
  share(path: string): string {
    return this.put(path, fmtShare(this.get(path)));
  }
  /** a share difference as unsigned points: -0.07 -> 7 pts */
  pts(path: string): string {
    return this.put(path, fmtPts(this.get(path)));
  }
  /** a share difference as signed points: -0.07 -> -7 pts */
  signedPts(path: string): string {
    return this.put(path, fmtSignedPts(this.get(path)));
  }
  /**
   * A share with a fixed number of percent decimals, for sentences whose shares must subtract to the change
   * they state (skills/common.ts shareMove): 0.57 -> 57%, 0.284 -> 28.4% at 1. Null: the usual share().
   */
  shareAt(path: string, decimals: 0 | 1 | null): string {
    if (decimals === null) return this.share(path);
    return this.put(path, `${roundHalfAway(this.get(path) * 100, decimals).toFixed(decimals)}%`);
  }
  /** An unsigned share change in points with fixed decimals: -0.136 -> 13.6 pts at 1. Null: the usual pts(). */
  ptsAt(path: string, decimals: 0 | 1 | null): string {
    if (decimals === null) return this.pts(path);
    const text = roundHalfAway(Math.abs(this.get(path)) * 100, decimals).toFixed(decimals);
    return this.put(path, `${text} ${text === '1' ? 'pt' : 'pts'}`);
  }
  /** a relative change as unsigned percent: -0.172 -> 17% */
  rel(path: string): string {
    return this.put(path, fmtRelChange(this.get(path)));
  }
  /** a 0..10 score: 8.7 */
  score(path: string): string {
    return this.put(path, fmtScore(this.get(path)));
  }
  /** an unsigned score difference: -0.7 -> 0.7 */
  scoreSize(path: string): string {
    return this.put(path, fmtScore(Math.abs(this.get(path))));
  }
  /** a small number with up to 2 decimals, as set in the model: 1, 1.5, 0.75 (rank boosts) */
  plain(path: string): string {
    return this.put(path, String(roundHalfAway(this.get(path), 2)));
  }
  /** a rank: 3rd */
  ordinal(path: string): string {
    return this.put(path, fmtOrdinal(this.get(path)));
  }
  /** a 0..100 percentile factor as an ordinal: 98.6 -> 99th */
  percentile(path: string): string {
    return this.put(path, fmtOrdinal(Math.round(this.get(path))));
  }
  /** a year: 2024 */
  year(path: string): string {
    return this.put(path, String(this.get(path)));
  }
  /** a named constant, as an integer */
  constant(name: keyof typeof CONSTANTS): string {
    return this.put(`const.${name}`, fmtInt(CONSTANTS[name]));
  }
}
