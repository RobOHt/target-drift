/**
 * Engine timings: the median of N runs of each operation, on
 *   - wasm:    DuckDB-WASM (the browser's engine, single thread) run in node through its blocking bindings,
 *   - native1: @duckdb/node-api with one thread,
 *   - native:  @duckdb/node-api with every thread.
 * Each run of "ensureFeatures" uses a fresh engine, so it measures a full build; "first" is the first
 * build after the tables load, when the WASM code is still cold.
 *
 * Usage: npx tsx scripts/bench-engine.ts [--runs 5] [--engines wasm,native1,native]
 */
import { readFile } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import type { Db } from '../src/engine/db';
import { openNodeDb } from '../src/engine/db-node';
import { openWasmNodeDb } from '../src/engine/db-wasm-node';
import { createEngine } from '../src/engine/engine';
import { DATA_FILES, type DataFile, loadTables } from '../src/engine/load';
import { DEFAULT_WEIGHTS, type DataMeta, type Engine, type Scope, type Weights } from '../src/engine/types';

const DATA = 'web/public/data';
const TRULICITY: Scope = { brand: 2, year: 2024 };
const OHIO: Scope = { ...TRULICITY, state: 'OH' };
const GROWTH: Weights = { brandVolume: 15, brandTrend: 13, brandShare: 15, classVolume: 20, switchOpportunity: 12, classGrowth: 25 };

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const RUNS = Number(arg('runs', '5'));
const ENGINES = arg('engines', 'wasm,native1,native').split(',');

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

async function time(f: () => Promise<unknown>): Promise<number> {
  const t0 = performance.now();
  await f();
  return performance.now() - t0;
}

interface Result {
  first: number;
  median: number;
}

async function measure(runs: number, f: (i: number) => Promise<unknown>): Promise<Result> {
  const ms: number[] = [];
  for (let i = 0; i < runs; i++) ms.push(await time(() => f(i)));
  return { first: ms[0]!, median: median(ms) };
}

/** Weights that differ per run, so each run builds a new ranked plan instead of reusing the cache. */
const varied = (i: number): Weights => ({ ...DEFAULT_WEIGHTS, brandVolume: 25 + i, classGrowth: 8 - i });

async function bench(name: string, open: () => Promise<Db>, meta: DataMeta, files: Record<DataFile, Uint8Array>) {
  const db = await open();
  if (name === 'native1') await db.exec('SET threads = 1');
  const out = new Map<string, Result>();
  const load = await time(() => loadTables(db, files, meta));
  out.set('load tables', { first: load, median: load });

  out.set('ensureFeatures Trulicity 2024', await measure(RUNS, () => createEngine(db, meta).ensureFeatures(2, 2024)));
  const engine: Engine = createEngine(db, meta);
  await engine.ensureFeatures(2, 2024);
  out.set('callPlan national, rank order', await measure(RUNS, () => engine.callPlan({ scope: TRULICITY, weights: DEFAULT_WEIGHTS })));
  out.set('callPlan Ohio, rank order', await measure(RUNS, () => engine.callPlan({ scope: OHIO, weights: DEFAULT_WEIGHTS })));
  out.set(
    'callPlan national, segment filter, new plan',
    await measure(RUNS, (i) => engine.callPlan({ scope: TRULICITY, weights: varied(i), segments: ['switch_out', 'shrinker'] })),
  );
  out.set(
    'callPlan national, segment filter, next page',
    await measure(RUNS, (i) => engine.callPlan({ scope: TRULICITY, weights: varied(RUNS - 1), segments: ['switch_out', 'shrinker'], offset: 100 * (i + 1) })),
  );
  const [top] = (await engine.callPlan({ scope: OHIO, weights: DEFAULT_WEIGHTS, limit: 1 })).rows;
  out.set('hcpDetail', await measure(RUNS, () => engine.hcpDetail(OHIO, top!.hcpId, DEFAULT_WEIGHTS)));
  out.set('drift, 2022 list', await measure(RUNS, () => engine.drift({ scope: TRULICITY, list: { kind: 'deciles', baseYear: 2022, minDecile: 6 } })));
  out.set('driftCurve', await measure(RUNS, () => engine.driftCurve(TRULICITY, 6)));
  out.set('scenario', await measure(RUNS, () => engine.scenario({ scope: TRULICITY, from: DEFAULT_WEIGHTS, to: GROWTH })));
  out.set('backtest Trulicity 2023 (first run builds 2023)', await measure(RUNS, () => engine.backtest(2, 2023, DEFAULT_WEIGHTS)));
  out.set('deciles', await measure(RUNS, () => engine.deciles(TRULICITY)));
  await db.close();
  return out;
}

const BUDGET: Record<string, string> = {
  'ensureFeatures Trulicity 2024': '1.5 s',
  'callPlan national, rank order': '300 ms',
  'callPlan Ohio, rank order': '300 ms',
  'callPlan national, segment filter, new plan': '300 ms',
  'callPlan national, segment filter, next page': '300 ms',
  scenario: '1 s',
};

async function main() {
  const meta = JSON.parse(await readFile(join(DATA, 'meta.json'), 'utf8')) as DataMeta;
  const files = {} as Record<DataFile, Uint8Array>;
  for (const f of DATA_FILES) files[f] = new Uint8Array(await readFile(join(DATA, f)));
  const openers: Record<string, () => Promise<Db>> = { wasm: openWasmNodeDb, native1: openNodeDb, native: openNodeDb };
  const results = new Map<string, Map<string, Result>>();
  for (const name of ENGINES) {
    if (!openers[name]) throw new Error(`unknown engine ${name}`);
    process.stderr.write(`running ${name}...\n`);
    results.set(name, await bench(name, openers[name], meta, files));
  }

  const cpu = cpus()[0]?.model.trim() ?? 'unknown cpu';
  console.log(`Engine benchmark: ${RUNS} runs, median ms (first run in brackets where it differs by over 20%)`);
  console.log(`${cpu}, ${cpus().length} threads, ${(totalmem() / 2 ** 30).toFixed(0)} GB, node ${process.version}, data ${meta.version}`);
  const ops = [...results.values().next().value!.keys()];
  const header = ['operation', 'budget', ...ENGINES];
  const rows = ops.map((op) => [
    op,
    BUDGET[op] ?? '',
    ...ENGINES.map((e) => {
      const r = results.get(e)!.get(op)!;
      const cell = r.median.toFixed(0);
      return Math.abs(r.first - r.median) > 0.2 * r.median ? `${cell} (${r.first.toFixed(0)})` : cell;
    }),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) => `| ${cells.map((c, i) => c.padEnd(widths[i]!)).join(' | ')} |`;
  console.log(line(header));
  console.log(`|${widths.map((w) => '-'.repeat(w + 2)).join('|')}|`);
  for (const r of rows) console.log(line(r));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
