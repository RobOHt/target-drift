/**
 * The contract every skill follows: run(engine, params, ctx) returns typed data, the SQL that produced it,
 * and notes. The narrative only formats and selects numbers from `data`; it does no arithmetic, so every
 * number in an answer is a field of a skill result (the grounding check proves it).
 */
import type { AskContext, Engine, SkillName } from '../../engine/types';
import type { Params } from '../params';

export interface SkillResult<D = unknown> {
  skill: SkillName;
  data: D;
  /** every statement that ran for this answer, each headed by its log label (the feature build is noted, not repeated) */
  sql: string[];
  /** caveats for this answer, shown with it */
  notes: string[];
}

/** The skill could not answer this input (an unknown pid, a weight already at zero); ask() turns it into help. */
export interface SkillProblem {
  skill: SkillName;
  problem: { code: 'pid_not_found' | 'no_change'; message: string };
  sql: string[];
}

export type SkillOutcome<D = unknown> = SkillResult<D> | SkillProblem;

export function isProblem<D>(o: SkillOutcome<D>): o is SkillProblem {
  return 'problem' in o;
}

export interface Skill<D = unknown> {
  name: SkillName;
  run(engine: Engine, params: Params, ctx: AskContext): Promise<SkillOutcome<D>>;
}

/** Log labels of statements that build shared state rather than answer the question. */
const INFRA_LABEL = /^(features|feature stats|drop )/;

/**
 * Run `fn` and return the SQL it caused, read from the Db query log (engine methods and engine.sql both log).
 * The feature table build is shared by every answer for a (brand, year) and runs only once, so it is
 * replaced by one comment naming the table; that keeps "Show SQL" the same on the first and the second ask.
 */
export async function captureSql<T>(engine: Engine, fn: () => Promise<T>, featureTables: string[] = []): Promise<{ value: T; sql: string[] }> {
  const log = engine.db.log;
  const mark = log[log.length - 1];
  const value = await fn();
  const start = mark ? log.lastIndexOf(mark) + 1 : 0;
  const sql = log
    .slice(start)
    .filter((e) => !INFRA_LABEL.test(e.label))
    .map((e) => `-- ${e.label}\n${e.sql.trim()}`);
  const header = featureTables.map((t) => `-- reads ${t}: the feature table of SPEC 4, built once per brand and year`);
  return { value, sql: [...header, ...sql] };
}
