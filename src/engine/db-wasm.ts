/**
 * DuckDB-WASM adapter for the browser. The wasm module and worker are served from this site
 * (Vite copies them into assets), so the app has no runtime dependency on a CDN.
 */
import * as duckdb from '@duckdb/duckdb-wasm';
import wasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-base.wasm?url';
import workerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-base.worker.js?url';
import { type Db, type QueryStat, type Row, normalizeRow, pushLog } from './db';

export interface WasmProgress {
  phase: 'engine' | 'ready';
  loadedBytes?: number;
  totalBytes?: number;
}

export async function openWasmDb(onProgress?: (p: WasmProgress) => void): Promise<Db> {
  const worker = new Worker(workerUrl);
  const logger = new duckdb.VoidLogger();
  const db = new duckdb.AsyncDuckDB(logger, worker);
  await db.instantiate(wasmUrl, null, (p) => {
    onProgress?.({ phase: 'engine', loadedBytes: p.bytesLoaded, totalBytes: p.bytesTotal });
  });
  // Files are registered as buffers, so no HTTP reads happen inside DuckDB; the option is set anyway
  // because DuckDB-WASM otherwise downloads whole remote files (force_full_http_reads defaults to true).
  await db.open({ filesystem: { forceFullHTTPReads: false } });
  const conn = await db.connect();
  const log: QueryStat[] = [];
  onProgress?.({ phase: 'ready' });

  async function run(sql: string, label: string): Promise<Row[]> {
    const t0 = performance.now();
    const table = await conn.query(sql);
    const rows = table.toArray().map((r: { toJSON(): Row }) => normalizeRow(r.toJSON()));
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
      await db.registerFileBuffer(name, bytes);
    },
    async close(): Promise<void> {
      await conn.close();
      await db.terminate();
      worker.terminate();
    },
  };
}
