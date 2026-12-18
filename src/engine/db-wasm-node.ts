/**
 * Node only: DuckDB-WASM, the browser's engine (single threaded, same 2.0.1 core), run in node through
 * its blocking bindings. Used by scripts/bench-engine.ts to time the engine the way the browser runs it,
 * and by tests/wasm.test.ts to check that WASM and native DuckDB build identical feature tables.
 * Not exported from index.ts.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import * as duckdb from '@duckdb/duckdb-wasm/blocking';
import { type Db, type QueryStat, type Row, normalizeRow, pushLog } from './db';

export async function openWasmNodeDb(): Promise<Db> {
  const require = createRequire(import.meta.url);
  const dist = dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs'));
  const bundles = { base: { mainModule: join(dist, 'duckdb-base.wasm'), mainWorker: join(dist, 'duckdb-node-base.worker.cjs') } };
  const db = await duckdb.createDuckDB(bundles, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME);
  await db.instantiate(() => undefined);
  db.open({});
  const conn = db.connect();
  const log: QueryStat[] = [];

  function run(sql: string, label: string): Row[] {
    const t0 = performance.now();
    const table = conn.query(sql);
    const rows = table.toArray().map((r: { toJSON(): Row }) => normalizeRow(r.toJSON()));
    pushLog(log, { label, sql, ms: performance.now() - t0, rows: rows.length, at: Date.now() });
    return rows;
  }

  return {
    log,
    async query<T extends Row = Row>(sql: string, label = 'query'): Promise<T[]> {
      return run(sql, label) as T[];
    },
    async exec(sql: string, label = 'exec'): Promise<void> {
      run(sql, label);
    },
    async registerFile(name: string, bytes: Uint8Array): Promise<void> {
      db.registerFileBuffer(name, bytes);
    },
    async close(): Promise<void> {
      conn.close();
      db.reset();
    },
  };
}
