import { describe, expect, it } from 'vitest';
import { openNodeDb, registerFromDisk } from '../src/engine/db-node';

describe('node adapter', () => {
  it('reads the shipped parquet', async () => {
    const db = await openNodeDb();
    await registerFromDisk(db, 'fact.parquet', 'web/public/data/fact.parquet');
    const rows = await db.query<{ year: number; claims: number }>(
      `SELECT year::INTEGER AS year, sum(claims)::DOUBLE AS claims FROM 'fact.parquet' WHERE product_id = 2 GROUP BY 1 ORDER BY 1`);
    expect(rows.length).toBe(6);
    expect(rows.find((r) => r.year === 2023)?.claims).toBe(4851616);
    await db.close();
  });
});
