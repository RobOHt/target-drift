/**
 * Feature flags (docs/SPEC.md 6). All on by default. Override with `?ff=ask:off,upload:on`, either in the
 * page query (`/?ff=ask:off#/drift`) or in the hash query (`#/drift?ff=ask:off`). Overrides persist in
 * localStorage, and the Diagnostics drawer can toggle them.
 */
import { useSyncExternalStore } from 'react';

export type FlagKey = 'ask' | 'whatIf' | 'upload' | 'backtest' | 'diagnostics';
export type Flags = Record<FlagKey, boolean>;

export const FLAG_KEYS: readonly FlagKey[] = ['ask', 'whatIf', 'upload', 'backtest', 'diagnostics'];

export const FLAG_INFO: Record<FlagKey, { label: string; description: string }> = {
  ask: { label: 'Ask', description: 'The Ask tab: plain language questions answered by fixed skills.' },
  whatIf: { label: 'What if', description: 'The What if tab: reweight the score and send changes for approval.' },
  upload: { label: 'NPI upload', description: 'Match your own NPI list on the Drift tab. Matching runs in this browser.' },
  backtest: { label: 'Backtest', description: 'The backtest table on the Data & method tab.' },
  diagnostics: { label: 'Diagnostics', description: 'The Diagnostics button and drawer: query log and these toggles.' },
};

export const DEFAULT_FLAGS: Flags = { ask: true, whatIf: true, upload: true, backtest: true, diagnostics: true };

const STORAGE_KEY = 'td.flags.v1';

function isFlagKey(k: string): k is FlagKey {
  return (FLAG_KEYS as readonly string[]).includes(k);
}

function parseBool(v: string): boolean | null {
  const s = v.trim().toLowerCase();
  if (['on', 'true', '1', 'yes'].includes(s)) return true;
  if (['off', 'false', '0', 'no'].includes(s)) return false;
  return null;
}

/** "ask:off,upload:on" to { ask: false, upload: true }. Unknown keys and values are ignored. */
export function parseFlagParam(param: string | null | undefined): Partial<Flags> {
  const out: Partial<Flags> = {};
  if (!param) return out;
  for (const part of param.split(',')) {
    const [rawKey, rawValue = 'on'] = part.split(/[:=]/);
    const key = (rawKey ?? '').trim();
    const value = parseBool(rawValue);
    if (isFlagKey(key) && value !== null) out[key] = value;
  }
  return out;
}

function readStored(): Partial<Flags> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Partial<Flags> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (isFlagKey(k) && typeof v === 'boolean') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeStored(overrides: Partial<Flags>): void {
  try {
    if (Object.keys(overrides).length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Private mode or storage full: flags still work for this session.
  }
}

let overrides: Partial<Flags> = {};
let current: Flags = { ...DEFAULT_FLAGS };
const listeners = new Set<() => void>();

function recompute(): void {
  current = { ...DEFAULT_FLAGS, ...overrides };
  for (const l of listeners) l();
}

/**
 * Read stored overrides, apply any `ff` parameter from the page query or the hash query, persist,
 * and remove `ff` from the page query so a later toggle is not undone by a reload.
 */
export function initFlags(loc: Pick<Location, 'search' | 'hash'> = window.location): Flags {
  overrides = readStored();
  const fromSearch = new URLSearchParams(loc.search).get('ff');
  const hashQuery = loc.hash.includes('?') ? loc.hash.slice(loc.hash.indexOf('?') + 1) : '';
  const fromHash = new URLSearchParams(hashQuery).get('ff');
  const fromUrl = { ...parseFlagParam(fromSearch), ...parseFlagParam(fromHash) };
  if (Object.keys(fromUrl).length > 0) {
    overrides = { ...overrides, ...fromUrl };
    // Keep only values that differ from the default, so "on" for a default flag clears its override.
    for (const k of FLAG_KEYS) if (overrides[k] === DEFAULT_FLAGS[k]) delete overrides[k];
    writeStored(overrides);
  }
  if (fromSearch !== null && typeof history !== 'undefined') {
    const params = new URLSearchParams(loc.search);
    params.delete('ff');
    const search = params.toString();
    history.replaceState(history.state, '', `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`);
  }
  recompute();
  return current;
}

export function getFlags(): Flags {
  return current;
}

export function setFlag(key: FlagKey, value: boolean): void {
  const next = { ...overrides, [key]: value };
  if (value === DEFAULT_FLAGS[key]) delete next[key];
  overrides = next;
  writeStored(overrides);
  recompute();
}

export function resetFlags(): void {
  overrides = {};
  writeStored(overrides);
  recompute();
}

export function subscribeFlags(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useFlags(): Flags {
  return useSyncExternalStore(subscribeFlags, getFlags, getFlags);
}

export function hasOverrides(): boolean {
  return Object.keys(overrides).length > 0;
}
