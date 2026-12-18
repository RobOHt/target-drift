/**
 * Load the shipped files into in-memory tables. Used by the browser boot and by node tests,
 * so both run the same tables: fact, hcp, geo, products (from meta.json).
 */
import type { Db } from './db';
import type { DataMeta } from './types';

export const DATA_FILES = ['fact.parquet', 'hcp.parquet', 'geo.parquet'] as const;
export type DataFile = (typeof DATA_FILES)[number];

export interface LoadTimings {
  registerMs: number;
  tablesMs: number;
}

function sqlString(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

/** Register the Parquet buffers and copy them into tables, then add a products table from meta. */
export async function loadTables(db: Db, files: Record<DataFile, Uint8Array>, meta: DataMeta): Promise<LoadTimings> {
  const t0 = performance.now();
  for (const name of DATA_FILES) await db.registerFile(name, files[name]);
  const t1 = performance.now();
  await db.exec(`CREATE OR REPLACE TABLE fact AS SELECT * FROM 'fact.parquet'`, 'load fact');
  await db.exec(`CREATE OR REPLACE TABLE hcp AS SELECT * FROM 'hcp.parquet'`, 'load hcp');
  await db.exec(`CREATE OR REPLACE TABLE geo AS SELECT * FROM 'geo.parquet'`, 'load geo');
  const values = meta.products
    .map((p) => `(${p.id}, ${sqlString(p.name)}, ${sqlString(p.molecule)}, ${sqlString(p.maker)})`)
    .join(', ');
  await db.exec(
    `CREATE OR REPLACE TABLE products AS SELECT * FROM (VALUES ${values}) AS t(product_id, name, molecule, maker)`,
    'load products',
  );
  return { registerMs: t1 - t0, tablesMs: performance.now() - t1 };
}
