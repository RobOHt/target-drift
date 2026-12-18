/**
 * Boot: open DuckDB-WASM, fetch meta.json, stream the Parquet files with byte progress, build the tables,
 * and create the analytics engine. The city list for the territory picker loads after the app is ready.
 *
 * The engine download runs in parallel with meta and data. Every step reports real progress and its
 * timing; timings feed the Data & method page. One run is shared by the whole app (React StrictMode
 * mounts effects twice in development, and a second boot would download everything again).
 */
import type { Db } from '../../../src/engine/db';
import { openWasmDb } from '../../../src/engine/db-wasm';
import { DATA_FILES, type DataFile, loadTables } from '../../../src/engine/load';
import type { DataMeta, Engine } from '../../../src/engine/types';
import { createEngineIfAvailable } from './engine';
import { checkFile, fetchBytes } from './fetch';

/** Size of duckdb-base.wasm in the pinned @duckdb/duckdb-wasm 1.33.1-dev136.0, used when the server
 * sends no usable Content-Length (compressed responses report the compressed size, or none). */
const DUCKDB_WASM_BYTES = 33_728_679;

export type StepId = 'engine' | 'data' | 'tables' | 'analytics';
export type StepStatus = 'waiting' | 'active' | 'done' | 'skipped' | 'error';

export interface FileProgress {
  name: string;
  loaded: number;
  total: number;
  done: boolean;
}

export interface BootStep {
  id: StepId;
  label: string;
  status: StepStatus;
  /** bytes for download steps */
  loaded?: number;
  total?: number;
  ms?: number;
  detail?: string;
  files?: FileProgress[];
}

export interface BootTimings {
  /** DuckDB-WASM download, compile and open */
  engineMs: number;
  /** meta.json */
  metaMs: number;
  /** the three Parquet files, from first request to last byte (runs in parallel with the engine) */
  dataMs: number;
  /** sha256 check of the downloaded files against meta.json (0 when the browser cannot hash) */
  verifyMs: number;
  /** registerFile for the Parquet buffers */
  registerMs: number;
  /** CREATE TABLE fact, hcp, geo, products */
  buildMs: number;
  /** createEngine */
  analyticsMs: number;
  /** boot start to ready */
  totalMs: number;
  /** page navigation start to ready */
  sincePageLoadMs: number;
  engineBytes: number;
  dataBytes: number;
  verified: boolean;
}

export interface BootResult {
  db: Db;
  meta: DataMeta;
  engine: Engine | null;
  engineReason: string | null;
  timings: BootTimings;
}

export interface BootState {
  status: 'loading' | 'ready' | 'error';
  steps: BootStep[];
  startedAt: number;
  result: BootResult | null;
  error: { step: StepId | null; message: string } | null;
  meta: DataMeta | null;
}

const STEP_LABELS: Record<StepId, string> = {
  engine: 'Query engine',
  data: 'Data files',
  tables: 'Tables',
  analytics: 'Analytics',
};

class StepError extends Error {
  constructor(
    readonly step: StepId,
    message: string,
    readonly inner?: unknown,
  ) {
    super(message);
  }
}

function describe(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url} answered HTTP ${res.status}`);
  return (await res.json()) as T;
}

function validateMeta(meta: unknown): asserts meta is DataMeta {
  const m = meta as Partial<DataMeta> | null;
  if (!m || typeof m !== 'object') throw new Error('meta.json is not an object');
  if (typeof m.version !== 'string') throw new Error('meta.json has no version');
  if (!Array.isArray(m.products) || m.products.length === 0) throw new Error('meta.json lists no products');
  if (!Array.isArray(m.years) || typeof m.latestYear !== 'number') throw new Error('meta.json lists no years');
  if (!m.files || typeof m.files !== 'object') throw new Error('meta.json lists no files');
  for (const f of DATA_FILES) if (!m.files[f]) throw new Error(`meta.json does not describe ${f}`);
}

type Listener = (s: BootState) => void;

export class BootRun {
  private state: BootState;
  private listeners = new Set<Listener>();
  private frame = 0;
  private db: Db | null = null;
  private disposed = false;
  readonly promise: Promise<BootResult>;

  constructor(private readonly base = './') {
    this.state = {
      status: 'loading',
      startedAt: performance.now(),
      steps: (['engine', 'data', 'tables', 'analytics'] as StepId[]).map((id) => ({
        id,
        label: STEP_LABELS[id],
        status: 'waiting',
      })),
      result: null,
      error: null,
      meta: null,
    };
    this.promise = this.run();
    // The error is surfaced through state; avoid an unhandled rejection report.
    this.promise.catch(() => undefined);
  }

  getState = (): BootState => this.state;

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** Release the worker when a failed run is replaced by a retry. */
  dispose(): void {
    this.disposed = true;
    if (this.state.status !== 'ready' && this.db) {
      this.db.close().catch(() => undefined);
      this.db = null;
    }
  }

  private emit(immediate = false): void {
    if (this.disposed) return;
    const flush = () => {
      this.frame = 0;
      for (const l of this.listeners) l(this.state);
    };
    if (immediate || typeof requestAnimationFrame === 'undefined') {
      if (this.frame) cancelAnimationFrame(this.frame);
      flush();
      return;
    }
    if (!this.frame) this.frame = requestAnimationFrame(flush);
  }

  private patch(id: StepId, p: Partial<BootStep>, immediate = false): void {
    // After a failure the screen shows where it stopped; late progress from parallel steps is ignored.
    if (this.state.status === 'error') return;
    this.state = {
      ...this.state,
      steps: this.state.steps.map((s) => (s.id === id ? { ...s, ...p } : s)),
    };
    this.emit(immediate);
  }

  private async run(): Promise<BootResult> {
    const t0 = performance.now();
    const base = this.base;

    // 1. Query engine (in parallel with meta and data).
    this.patch('engine', { status: 'active', loaded: 0, total: DUCKDB_WASM_BYTES }, true);
    const engineP = (async () => {
      try {
        const db = await openWasmDb((p) => {
          if (p.phase !== 'engine') return;
          const loaded = p.loadedBytes ?? 0;
          const reported = p.totalBytes ?? 0;
          const total = reported > 0 && loaded <= reported ? reported : Math.max(DUCKDB_WASM_BYTES, loaded);
          this.patch('engine', { loaded, total, detail: loaded >= total ? 'Starting' : undefined });
        });
        this.db = db;
        const ms = performance.now() - t0;
        const step = this.state.steps.find((s) => s.id === 'engine');
        const bytes = step?.loaded && step.loaded > 0 ? step.loaded : DUCKDB_WASM_BYTES;
        this.patch('engine', { status: 'done', ms, loaded: bytes, total: bytes, detail: undefined }, true);
        return { db, ms, bytes };
      } catch (e) {
        throw new StepError('engine', `The query engine did not start: ${describe(e)}`, e);
      }
    })();

    // 2. meta.json, then the Parquet files with byte progress.
    this.patch('data', { status: 'active', detail: 'meta.json' }, true);
    const dataP = (async () => {
      let meta: DataMeta;
      const tMeta = performance.now();
      try {
        const raw = await fetchJson<unknown>(`${base}data/meta.json`);
        validateMeta(raw);
        meta = raw;
      } catch (e) {
        throw new StepError('data', `Could not read the data description (meta.json): ${describe(e)}`, e);
      }
      const metaMs = performance.now() - tMeta;
      this.state = { ...this.state, meta };
      const files: FileProgress[] = DATA_FILES.map((name) => ({
        name,
        loaded: 0,
        total: meta.files[name]?.bytes ?? 0,
        done: false,
      }));
      const total = files.reduce((a, f) => a + f.total, 0);
      this.patch('data', { files, loaded: 0, total, detail: undefined }, true);

      const tData = performance.now();
      const update = (name: string, loaded: number, done = false) => {
        const step = this.state.steps.find((s) => s.id === 'data');
        const next = (step?.files ?? files).map((f) => (f.name === name ? { ...f, loaded, done: done || f.done } : f));
        this.patch('data', { files: next, loaded: next.reduce((a, f) => a + f.loaded, 0) }, done);
      };
      let buffers: Uint8Array[];
      try {
        buffers = await Promise.all(
          DATA_FILES.map(async (name) => {
            const expected = meta.files[name]?.bytes ?? 0;
            const bytes = await fetchBytes(`${base}data/${name}?v=${encodeURIComponent(meta.version)}`, expected, (n) =>
              update(name, n),
            );
            if (expected > 0 && bytes.byteLength !== expected) {
              throw new Error(
                `${name} has ${bytes.byteLength.toLocaleString('en-US')} bytes, expected ${expected.toLocaleString('en-US')}. A cached copy may be stale.`,
              );
            }
            update(name, bytes.byteLength, true);
            return bytes;
          }),
        );
      } catch (e) {
        throw new StepError('data', `Could not download the data: ${describe(e)}`, e);
      }
      const dataMs = performance.now() - tData;

      // Check content against meta.json (needs a secure context; skipped elsewhere).
      const tv = performance.now();
      let verified = false;
      try {
        const checks = await Promise.all(
          buffers.map((b, i) => checkFile(DATA_FILES[i] as DataFile, b, meta.files[DATA_FILES[i] as DataFile])),
        );
        verified = checks.every(Boolean);
      } catch (e) {
        throw new StepError('data', describe(e), e);
      }
      const verifyMs = verified ? performance.now() - tv : 0;
      this.patch('data', { status: 'done', ms: metaMs + dataMs, loaded: total, detail: undefined }, true);
      const fileMap = Object.fromEntries(DATA_FILES.map((n, i) => [n, buffers[i] as Uint8Array])) as Record<
        DataFile,
        Uint8Array
      >;
      return { meta, files: fileMap, metaMs, dataMs, verifyMs, verified, bytes: total };
    })();

    try {
      const [eng, data] = await Promise.all([engineP, dataP]);
      const { db } = eng;
      const { meta } = data;

      // 3. Tables and the territory index.
      this.patch('tables', { status: 'active', detail: 'Copying Parquet into tables' }, true);
      const tTables = performance.now();
      let registerMs = 0;
      let buildMs = 0;
      try {
        const t = await loadTables(db, data.files, meta);
        registerMs = t.registerMs;
        buildMs = t.tablesMs;
      } catch (e) {
        throw new StepError('tables', `Could not build the tables: ${describe(e)}`, e);
      }
      this.patch('tables', { status: 'done', ms: performance.now() - tTables, detail: undefined }, true);

      // 4. Analytics engine, when this build includes it.
      this.patch('analytics', { status: 'active' }, true);
      const tA = performance.now();
      let engine: Engine | null = null;
      let engineReason: string | null = null;
      try {
        const out = await createEngineIfAvailable(db, meta);
        engine = out.engine;
        engineReason = out.reason;
      } catch (e) {
        // The shell, Data & method and Diagnostics still work on the raw Db.
        engine = null;
        engineReason = `The analytics engine failed to start: ${describe(e)}`;
        console.error(e);
      }
      const analyticsMs = performance.now() - tA;
      this.patch(
        'analytics',
        engine
          ? { status: 'done', ms: analyticsMs }
          : { status: 'skipped', ms: analyticsMs, detail: engineReason ?? undefined },
        true,
      );

      const now = performance.now();
      const result: BootResult = {
        db,
        meta,
        engine,
        engineReason,
        timings: {
          engineMs: eng.ms,
          metaMs: data.metaMs,
          dataMs: data.dataMs,
          verifyMs: data.verifyMs,
          registerMs,
          buildMs,
          analyticsMs,
          totalMs: now - t0,
          sincePageLoadMs: now,
          engineBytes: eng.bytes,
          dataBytes: data.bytes,
          verified: data.verified,
        },
      };
      this.state = { ...this.state, status: 'ready', result };
      this.emit(true);
      return result;
    } catch (e) {
      const step = e instanceof StepError ? e.step : null;
      const message = describe(e);
      if (step) this.patch(step, { status: 'error', detail: undefined }, true);
      // Other steps still running stop here; show them as stopped, not spinning.
      this.state = {
        ...this.state,
        steps: this.state.steps.map((s) =>
          s.status === 'active' ? { ...s, status: 'waiting', detail: 'Stopped', loaded: undefined, total: undefined } : s,
        ),
      };
      this.state = { ...this.state, status: 'error', error: { step, message } };
      this.emit(true);
      console.error(e instanceof StepError && e.inner ? e.inner : e);
      // Free the worker if the engine opened before another step failed.
      engineP.then((x) => x.db.close().catch(() => undefined)).catch(() => undefined);
      this.db = null;
      throw e;
    }
  }
}

let current: BootRun | null = null;

export function getBootRun(): BootRun {
  if (!current) current = new BootRun();
  return current;
}

export function retryBoot(): BootRun {
  current?.dispose();
  current = new BootRun();
  return current;
}
