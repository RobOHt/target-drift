/**
 * The Ask session: every question asked in this tab, newest first, with its answer. Kept in memory while the
 * app runs and in sessionStorage across reloads (closing the tab clears it). Questions run one at a time, in
 * the order asked, because DuckDB-WASM runs one query at a time anyway.
 *
 * Answer ids are deterministic (a hash of the skill, its parameters and the data version), so when a later
 * question gets an id already on screen the entry points back to the earlier one: "Same answer as before".
 */
import { useSyncExternalStore } from 'react';
import { ask } from '../../../../src/advisor';
import type { Answer, AskContext, Engine, Scope, Weights } from '../../../../src/engine/types';

export interface AskEntry {
  key: string;
  question: string;
  /** the context the question was asked in */
  scope: Scope;
  weights: Weights;
  askedAt: number;
  status: 'pending' | 'done' | 'error';
  answer: Answer | null;
  error: string | null;
  /** key of the earlier entry with the same answer id, if any */
  repeatOf: string | null;
}

const STORAGE_KEY = 'td.ask.session.v1';
const LIMIT = 40;

let entries: AskEntry[] = load();
const listeners = new Set<() => void>();
let queue: Promise<void> = Promise.resolve();
let counter = 0;

function isEntry(x: unknown): x is AskEntry {
  if (!x || typeof x !== 'object') return false;
  const e = x as Record<string, unknown>;
  return typeof e.key === 'string' && typeof e.question === 'string' && e.status === 'done' && !!e.answer && typeof e.answer === 'object';
}

function load(): AskEntry[] {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter(isEntry).slice(0, LIMIT) : [];
  } catch {
    return [];
  }
}

function save(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entries.filter((e) => e.status === 'done')));
  } catch {
    // Storage full or blocked: the session still lives in memory.
  }
}

function emit(): void {
  save();
  for (const l of listeners) l();
}

function patch(key: string, change: Partial<AskEntry>): void {
  entries = entries.map((e) => (e.key === key ? { ...e, ...change } : e));
  emit();
}

/** The earlier entry (asked before `key`) whose answer has this id. */
function earlierWithId(key: string, answerId: string): AskEntry | undefined {
  const i = entries.findIndex((e) => e.key === key);
  return entries.slice(i + 1).find((e) => e.status === 'done' && e.answer?.answerId === answerId);
}

/** Ask a question in a context; returns the new entry's key. The answer arrives through the store. */
export function askQuestion(engine: Engine, question: string, ctx: AskContext): string {
  const key = `q${Date.now().toString(36)}${(counter++).toString(36)}`;
  const entry: AskEntry = {
    key,
    question,
    scope: { ...ctx.scope },
    weights: { ...ctx.weights },
    askedAt: Date.now(),
    status: 'pending',
    answer: null,
    error: null,
    repeatOf: null,
  };
  entries = [entry, ...entries].slice(0, LIMIT);
  emit();
  queue = queue.then(async () => {
    try {
      const answer = await ask(engine, question, { scope: entry.scope, weights: entry.weights });
      patch(key, { status: 'done', answer, repeatOf: earlierWithId(key, answer.answerId)?.key ?? null });
    } catch (e) {
      patch(key, { status: 'error', error: e instanceof Error ? e.message : String(e) });
    }
  });
  return key;
}

/**
 * Run work (warming the feature table, finding the top HCP for a suggestion) in the same queue as questions,
 * so a question asked meanwhile waits here rather than inside its own timing.
 */
export function runInQueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function clearSession(): void {
  entries = entries.filter((e) => e.status === 'pending');
  emit();
}

export function getEntries(): AskEntry[] {
  return entries;
}

export function subscribeSession(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useAskSession(): AskEntry[] {
  return useSyncExternalStore(subscribeSession, getEntries, getEntries);
}

/** The last `q` this page acted on, so a deep link asks once, not again on every render or remount. */
export const deepLink = { handled: null as string | null };
