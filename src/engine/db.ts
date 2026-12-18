/**
 * The only thing the engine needs from DuckDB. Two adapters implement it:
 * db-wasm.ts (DuckDB-WASM in the browser) and db-node.ts (@duckdb/node-api, used by tests and evals),
 * both on DuckDB core 2.0.1, so the same SQL runs and gives the same answers in both places.
 *
 * Rules for SQL that crosses this boundary:
 *  - every numeric output column is INTEGER, DOUBLE or FLOAT (cast sums and counts explicitly);
 *    adapters still turn any bigint into a number, but casting keeps the contract obvious;
 *  - user text never reaches SQL except through lit() in sql.ts.
 */
export type Row = Record<string, unknown>;

export interface QueryStat {
  label: string;
  sql: string;
  ms: number;
  rows: number;
  at: number;
}

export interface Db {
  /** Run a query and return plain JS rows. `label` names it in the diagnostics log. */
  query<T extends Row = Row>(sql: string, label?: string): Promise<T[]>;
  /** Run statements that return nothing (CREATE, INSERT, SET). */
  exec(sql: string, label?: string): Promise<void>;
  /** Register an in-memory file (for example a Parquet buffer or a user's CSV) under a name. */
  registerFile(name: string, bytes: Uint8Array): Promise<void>;
  /** Every query run so far, newest last (bounded). */
  readonly log: QueryStat[];
  close(): Promise<void>;
}

export function normalizeValue(v: unknown): unknown {
  if (typeof v === 'bigint') return Number(v);
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(normalizeValue);
  if (v && typeof v === 'object' && !(v instanceof Uint8Array)) {
    // Arrow structs and lists come through as objects with toJSON.
    const maybe = v as { toJSON?: () => unknown };
    if (typeof maybe.toJSON === 'function') return normalizeValue(maybe.toJSON());
    const out: Row = {};
    for (const [k, x] of Object.entries(v as Row)) out[k] = normalizeValue(x);
    return out;
  }
  return v;
}

export function normalizeRow(r: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(r)) out[k] = normalizeValue(v);
  return out;
}

export const LOG_LIMIT = 300;

export function pushLog(log: QueryStat[], stat: QueryStat): void {
  log.push(stat);
  if (log.length > LOG_LIMIT) log.splice(0, log.length - LOG_LIMIT);
}
