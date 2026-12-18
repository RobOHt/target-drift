// Temporary spike: prove DuckDB-WASM loads the shipped Parquet and answers a query in the browser.
import { openWasmDb } from '../../src/engine/db-wasm';

async function main() {
  const el = document.getElementById('root')!;
  const t0 = performance.now();
  const db = await openWasmDb();
  const t1 = performance.now();
  for (const f of ['fact.parquet', 'hcp.parquet', 'geo.parquet']) {
    const buf = new Uint8Array(await (await fetch(`./data/${f}`)).arrayBuffer());
    await db.registerFile(f, buf);
  }
  const t2 = performance.now();
  await db.exec(`CREATE TABLE fact AS SELECT * FROM 'fact.parquet'`);
  await db.exec(`CREATE TABLE hcp AS SELECT * FROM 'hcp.parquet'`);
  const t3 = performance.now();
  const rows = await db.query(`SELECT year::INTEGER AS year, sum(claims)::DOUBLE AS claims, count(*)::INTEGER AS n FROM fact WHERE product_id = 2 GROUP BY 1 ORDER BY 1`);
  const t4 = performance.now();
  el.textContent = JSON.stringify({ engineMs: Math.round(t1 - t0), fetchMs: Math.round(t2 - t1), loadMs: Math.round(t3 - t2), queryMs: Math.round(t4 - t3), rows });
}
main().catch((e) => { document.getElementById('root')!.textContent = 'ERROR ' + String(e?.stack || e); });
