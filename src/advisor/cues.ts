/**
 * Cue phrases: the small pattern language the router and the refusal rules are written in.
 *
 *   "losing share"        the words in a row
 *   "lose|losing share"   either word, then "share"
 *   "where ... go"        "where", then "go" anywhere later in the question
 *   "^ is <product> growing"  "^" anchors the phrase to the start of the question
 *   "new <product> writers"  placeholders match masked entities: <product> <state> <region> <year> <pid> <specialty>
 *
 * Cues are matched against the masked tokens from extractEntities, so "New York" can never count as "new".
 * That is the whole language: no regular expressions in the tables, so a reviewer can read them as phrases.
 */

export interface Cue {
  text: string;
  /** the first segment must start at token 0 */
  anchored: boolean;
  /** contiguous segments separated by gaps; each segment is a list of alternatives per position */
  segments: string[][][];
}

export function compileCue(text: string): Cue {
  const words = text.trim().split(/\s+/);
  const anchored = words[0] === '^';
  const segments: string[][][] = [[]];
  for (const word of anchored ? words.slice(1) : words) {
    if (word === '...') {
      segments.push([]);
      continue;
    }
    segments[segments.length - 1]!.push(word.split('|'));
  }
  return { text, anchored, segments: segments.filter((s) => s.length > 0) };
}

function segmentAt(tokens: readonly string[], seg: string[][], from: number): number {
  for (let i = from; i + seg.length <= tokens.length; i++) {
    let ok = true;
    for (let k = 0; k < seg.length && ok; k++) ok = seg[k]!.includes(tokens[i + k]!);
    if (ok) return i;
  }
  return -1;
}

/** Index of the first token of the earliest match, or -1. Gaps are unbounded but keep the order. */
export function cueIndex(tokens: readonly string[], cue: Cue): number {
  let from = 0;
  let first = -1;
  for (const seg of cue.segments) {
    const at = segmentAt(tokens, seg, from);
    if (at < 0) return -1;
    if (first < 0) {
      if (cue.anchored && at !== 0) return -1;
      first = at;
    }
    from = at + seg.length;
  }
  return first;
}

export function cueMatches(tokens: readonly string[], cue: Cue): boolean {
  return cueIndex(tokens, cue) >= 0;
}

/** Every plain word used in a list of cue texts (for the fuzzy-correction guard). */
export function cueWords(texts: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of texts) {
    for (const w of t.split(/\s+/)) {
      if (w === '...') continue;
      for (const alt of w.split('|')) if (/^[a-z0-9]+$/.test(alt)) out.push(alt);
    }
  }
  return out;
}
