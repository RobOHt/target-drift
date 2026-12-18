/**
 * Hash routes. Every view is a shareable link, for example `#/call-plan?brand=2&year=2024&state=OH`.
 * Scope keys come first in a fixed order so equal states always give equal links.
 */
import type { FlagKey } from '../flags';

export type ViewId = 'drift' | 'call-plan' | 'what-if' | 'ask' | 'data' | 'dev-components' | 'not-found';

export interface ViewDef {
  id: ViewId;
  path: string;
  label: string;
  /** feature flag that hides the view */
  flag?: FlagKey;
}

/** Views in tab order. */
export const VIEWS: readonly ViewDef[] = [
  { id: 'drift', path: 'drift', label: 'Drift' },
  { id: 'call-plan', path: 'call-plan', label: 'Call plan' },
  { id: 'what-if', path: 'what-if', label: 'What if', flag: 'whatIf' },
  { id: 'ask', path: 'ask', label: 'Ask', flag: 'ask' },
  { id: 'data', path: 'data', label: 'Data & method' },
];

export const GALLERY_PATH = 'dev/components';
export const DEFAULT_VIEW: ViewId = 'drift';

/** Scope keys in link order. */
export const SCOPE_KEYS = ['brand', 'year', 'region', 'state', 'city', 'spec'] as const;
export type ScopeKey = (typeof SCOPE_KEYS)[number];

export interface RawRoute {
  path: string;
  params: Record<string, string>;
}

export function viewForPath(path: string): ViewId {
  if (path === '' ) return DEFAULT_VIEW;
  if (path === GALLERY_PATH) return 'dev-components';
  return VIEWS.find((v) => v.path === path)?.id ?? 'not-found';
}

export function pathForView(view: ViewId): string {
  if (view === 'dev-components') return GALLERY_PATH;
  return VIEWS.find((v) => v.id === view)?.path ?? VIEWS[0]!.path;
}

/** "#/call-plan?brand=2&year=2024" to { path: "call-plan", params: { brand: "2", year: "2024" } } */
export function parseHash(hash: string): RawRoute {
  const h = hash.startsWith('#') ? hash.slice(1) : hash;
  const qi = h.indexOf('?');
  const rawPath = qi === -1 ? h : h.slice(0, qi);
  const query = qi === -1 ? '' : h.slice(qi + 1);
  const path = rawPath.replace(/^\/+|\/+$/g, '');
  const params: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(query)) params[k] = v;
  return { path, params };
}

function enc(v: string): string {
  // Keep links readable: encode, then restore characters that are safe in a fragment query.
  return encodeURIComponent(v).replace(/%2C/gi, ',').replace(/%3A/gi, ':').replace(/%20/g, '+');
}

export function buildHash(path: string, params: Record<string, string | undefined>): string {
  const parts: string[] = [];
  for (const k of SCOPE_KEYS) {
    const v = params[k];
    if (v !== undefined && v !== '') parts.push(`${k}=${enc(v)}`);
  }
  const rest = Object.keys(params)
    .filter((k) => !(SCOPE_KEYS as readonly string[]).includes(k))
    .sort();
  for (const k of rest) {
    const v = params[k];
    if (v !== undefined && v !== '') parts.push(`${enc(k)}=${enc(v)}`);
  }
  return `#/${path}${parts.length ? `?${parts.join('&')}` : ''}`;
}

export function isGalleryHash(hash: string): boolean {
  return parseHash(hash).path === GALLERY_PATH;
}
