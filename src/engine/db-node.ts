/**
 * @duckdb/node-api adapter, used by unit tests, the golden cross check and the evals.
 * Same DuckDB core (2.0.1) as the browser build, so SQL results match.
 */
import { DuckDBInstance } from '@duckdb/node-api';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Db, type QueryStat, type Row, normalizeRow, pushLog } from './db';

export async function openNodeDb(): Promise<Db> {
  const instance = await DuckDBInstance.create(':memory:');
  const conn = await instance.connect();
  const log: QueryStat[] = [];
  // registerFile writes buffers to a private temp folder and maps the name to that path.
  const dir = mkdtempSync(join(tmpdir(), 'target-drift-'));
  const files = new Map<string, string>();

  function resolve(sql: string): string {
    let out = sql;
    for (const [name, path] of files) out = out.split(`'${name}'`).join(`'${path.replace(/\\/g, '/')}'`);
    return out;
  }

  async function run(sql: string, label: string): Promise<Row[]> {
    const t0 = performance.now();
    const reader = await conn.runAndReadAll(resolve(sql));
    const rows = (reader.getRowObjectsJS() as Row[]).map(normalizeRow);
    pushLog(log, { label, sql, ms: performance.now() - t0, rows: rows.length, at: Date.now() });
    return rows;
  }

  return {
    log,
    async query<T extends Row = Row>(sql: string, label = 'query'): Promise<T[]> {
      return (await run(sql, label)) as T[];
    },
    async exec(sql: string, label = 'exec'): Promise<void> {
      await run(sql, label);
    },
    async registerFile(name: string, bytes: Uint8Array): Promise<void> {
      const path = join(dir, name.replace(/[^\w.-]/g, '_'));
      writeFileSync(path, bytes);
      files.set(name, path);
    },
    async close(): Promise<void> {
      conn.closeSync();
      instance.closeSync();
    },
  };
}

/** Convenience for tests: register a file from disk under the name the engine expects. */
export async function registerFromDisk(db: Db, name: string, path: string): Promise<void> {
  await db.registerFile(name, new Uint8Array(await readFile(path)));
}
