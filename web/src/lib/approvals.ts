/**
 * Approvals (docs/SPEC.md 3.7): weight changes sent from What if, kept in localStorage.
 * Approving one makes its `to` weights the active weights. Other tabs see changes through the storage event.
 */
import { useSyncExternalStore } from 'react';
import { type Approval, DEFAULT_WEIGHTS, type FactorKey, type Weights } from '../../../src/engine/types';

const APPROVALS_KEY = 'td.approvals.v1';
const WEIGHTS_KEY = 'td.weights.v1';

const FACTOR_KEYS = Object.keys(DEFAULT_WEIGHTS) as FactorKey[];

export function isWeights(x: unknown): x is Weights {
  if (!x || typeof x !== 'object') return false;
  const w = x as Record<string, unknown>;
  return FACTOR_KEYS.every((k) => typeof w[k] === 'number' && Number.isFinite(w[k]) && (w[k] as number) >= 0);
}

export function weightsSum(w: Weights): number {
  return FACTOR_KEYS.reduce((a, k) => a + w[k], 0);
}

export function sameWeights(a: Weights, b: Weights): boolean {
  return FACTOR_KEYS.every((k) => a[k] === b[k]);
}

function isApproval(x: unknown): x is Approval {
  if (!x || typeof x !== 'object') return false;
  const a = x as Record<string, unknown>;
  return (
    typeof a.id === 'string' &&
    typeof a.createdAt === 'string' &&
    typeof a.brand === 'number' &&
    typeof a.year === 'number' &&
    typeof a.summary === 'string' &&
    (a.status === 'pending' || a.status === 'approved' || a.status === 'rejected') &&
    isWeights(a.from) &&
    isWeights(a.to) &&
    !!a.scope &&
    typeof a.scope === 'object'
  );
}

function read<T>(key: string, guard: (x: unknown) => x is T): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    return guard(v) ? v : null;
  } catch {
    return null;
  }
}

function readList(): Approval[] {
  try {
    const raw = localStorage.getItem(APPROVALS_KEY);
    if (!raw) return [];
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter(isApproval) : [];
  } catch {
    return [];
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable: the in-memory copy still serves this session.
  }
}

let approvals: Approval[] = [];
let activeWeights: Weights = DEFAULT_WEIGHTS;
let loaded = false;
const listeners = new Set<() => void>();

function load(): void {
  approvals = readList();
  const w = read(WEIGHTS_KEY, isWeights);
  activeWeights = w && weightsSum(w) === 100 ? w : DEFAULT_WEIGHTS;
  loaded = true;
}

function ensureLoaded(): void {
  if (!loaded) load();
}

function notify(): void {
  for (const l of listeners) l();
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === APPROVALS_KEY || e.key === WEIGHTS_KEY || e.key === null) {
      load();
      notify();
    }
  });
}

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `ap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function listApprovals(): Approval[] {
  ensureLoaded();
  return approvals;
}

export function pendingCount(): number {
  return listApprovals().filter((a) => a.status === 'pending').length;
}

export function addApproval(input: Omit<Approval, 'id' | 'createdAt' | 'status' | 'decidedAt'>): Approval {
  ensureLoaded();
  const a: Approval = { ...input, id: newId(), createdAt: new Date().toISOString(), status: 'pending' };
  approvals = [a, ...approvals];
  write(APPROVALS_KEY, approvals);
  notify();
  return a;
}

export function decideApproval(id: string, status: 'approved' | 'rejected'): void {
  ensureLoaded();
  const target = approvals.find((a) => a.id === id);
  if (!target || target.status !== 'pending') return;
  const decided: Approval = { ...target, status, decidedAt: new Date().toISOString() };
  approvals = approvals.map((a) => (a.id === id ? decided : a));
  write(APPROVALS_KEY, approvals);
  if (status === 'approved') {
    activeWeights = { ...decided.to };
    write(WEIGHTS_KEY, activeWeights);
  }
  notify();
}

export function getActiveWeights(): Weights {
  ensureLoaded();
  return activeWeights;
}

/** Go back to the default weights (SPEC 3.2). Does not change any approval. */
export function resetActiveWeights(): void {
  ensureLoaded();
  activeWeights = DEFAULT_WEIGHTS;
  try {
    localStorage.removeItem(WEIGHTS_KEY);
  } catch {
    // ignore
  }
  notify();
}

/** Remove every stored approval (used by the gallery and tests). */
export function clearApprovals(): void {
  approvals = [];
  write(APPROVALS_KEY, approvals);
  notify();
}

export function subscribeApprovals(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useApprovals(): Approval[] {
  return useSyncExternalStore(subscribeApprovals, listApprovals, listApprovals);
}

export function useActiveWeights(): Weights {
  return useSyncExternalStore(subscribeApprovals, getActiveWeights, getActiveWeights);
}
