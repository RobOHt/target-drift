/**
 * Node only (tests, golden check, bench, evals): open DuckDB and load the shipped files from disk,
 * exactly as the browser does from HTTP. Not exported from index.ts, so the browser bundle never sees `node:fs`.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from './db';
import { openNodeDb } from './db-node';
import { createEngine, type EngineOptions } from './engine';
import { DATA_FILES, type DataFile, type LoadTimings, loadTables } from './load';
import type { DataMeta, Engine } from './types';

export const DATA_DIR = 'web/public/data';

export interface NodeData {
  db: Db;
  meta: DataMeta;
  timings: LoadTimings;
  /** reads another shipped file (npi_hash.parquet) on demand, like fetch in the browser */
  loadFile: (name: string) => Promise<Uint8Array>;
}

export async function openNodeData(dir = DATA_DIR): Promise<NodeData> {
  const loadFile = async (name: string) => new Uint8Array(await readFile(join(dir, name)));
  const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8')) as DataMeta;
  const db = await openNodeDb();
  const files = {} as Record<DataFile, Uint8Array>;
  for (const name of DATA_FILES) files[name] = await loadFile(name);
  const timings = await loadTables(db, files, meta);
  return { db, meta, timings, loadFile };
}

/** An engine over the shipped data, with npi_hash.parquet read from the same folder on demand. */
export async function openNodeEngine(dir = DATA_DIR, options: Omit<EngineOptions, 'loadFile'> = {}): Promise<NodeData & { engine: Engine }> {
  const data = await openNodeData(dir);
  return { ...data, engine: createEngine(data.db, data.meta, { ...options, loadFile: data.loadFile }) };
}
