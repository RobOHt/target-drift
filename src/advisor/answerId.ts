/**
 * Answer ids: FNV-1a 64 over "skill|canonical params JSON|data version", shown as 8 hex characters.
 *
 * The same skill call on the same data always gets the same id, whatever words the question used, so an id
 * names an answer, not a question. A new data version changes every id. Refusals and help answers get ids too
 * (from their category or reason), so every card can be cited.
 */
import type { SkillCall } from '../engine/types';
import { canonicalParams } from './params';

const OFFSET = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MASK = 0xffffffffffffffffn;

/** 64-bit FNV-1a over the UTF-8 bytes of `input`. */
export function fnv1a64(input: string): bigint {
  let h = OFFSET;
  for (const byte of new TextEncoder().encode(input)) {
    h ^= BigInt(byte);
    h = (h * PRIME) & MASK;
  }
  return h;
}

/** The exact string that is hashed; exported so tests and the Show SQL panel can display it. */
export function answerKey(skill: string, params: SkillCall['params'], dataVersion: string): string {
  return `${skill}|${JSON.stringify(canonicalParams(params))}|${dataVersion}`;
}

/** 16 hex characters of the full hash. */
export function answerHash(skill: string, params: SkillCall['params'], dataVersion: string): string {
  return fnv1a64(answerKey(skill, params, dataVersion)).toString(16).padStart(16, '0');
}

/** The id shown on the card: the first 8 hex characters. */
export function answerId(skill: string, params: SkillCall['params'], dataVersion: string): string {
  return answerHash(skill, params, dataVersion).slice(0, 8);
}
