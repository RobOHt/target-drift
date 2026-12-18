/**
 * Creates the analytics engine for the browser: `createEngine` from src/engine/engine.ts, with a `loadFile`
 * that fetches other shipped files (npi_hash.parquet, loaded only when a user matches their own NPI list)
 * from this site, cache-busted with the data version and checked against meta.json.
 */
import type { Db } from '../../../src/engine/db';
import { createEngine } from '../../../src/engine/engine';
import type { DataMeta, Engine } from '../../../src/engine/types';
import { checkFile, fetchBytes } from './fetch';

export interface EngineOutcome {
  engine: Engine | null;
  /** Why there is no engine, in plain words, when engine is null. */
  reason: string | null;
}

export function browserLoadFile(meta: DataMeta, base = './'): (name: string) => Promise<Uint8Array> {
  return async (name: string) => {
    if (!/^[\w.-]+$/.test(name)) throw new Error(`Refusing to load ${name}`);
    const want = meta.files[name];
    const bytes = await fetchBytes(`${base}data/${name}?v=${encodeURIComponent(meta.version)}`, want?.bytes ?? 0);
    await checkFile(name, bytes, want);
    return bytes;
  };
}

export async function createEngineIfAvailable(db: Db, meta: DataMeta): Promise<EngineOutcome> {
  const engine = createEngine(db, meta, { loadFile: browserLoadFile(meta) });
  return { engine, reason: null };
}
