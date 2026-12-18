/**
 * The link contract between views. Every view state that another view (or an Ask answer) can point at is a
 * URL hash, so next steps, stories and HCP links are plain links that work with back and forward.
 *
 *   #/call-plan?<scope>&seg=switch_out,new_writer&sort=score&hcp=1234
 *   #/drift?<scope>&base=2022&cut=6            (list=upload reads the uploaded list from sessionStorage)
 *   #/what-if?<scope>&w=25,20,15,20,12,8       (proposed weights in FACTOR_KEYS order)
 *   #/ask?<scope>&q=Where+did+the+prescribers+we+lost+go%3F
 *
 * <scope> is brand, year, region, state, city, spec (see web/src/state/route.ts).
 */
import { FACTOR_KEYS } from '../../../src/engine/model';
import type { ListSpec, NextStep, Scope, Segment, Weights } from '../../../src/engine/types';
import { buildHash, pathForView, type ViewId } from '../state/route';

export const UPLOADED_LIST_KEY = 'td.uploadedList';

const SEGMENT_SET: ReadonlySet<string> = new Set<Segment>([
  'lapsed', 'new_writer', 'switch_out', 'switch_in', 'grower', 'shrinker', 'steady', 'untapped', 'non_writer',
]);

export function scopeParams(scope: Partial<Scope>): Record<string, string | undefined> {
  return {
    brand: scope.brand === undefined ? undefined : String(scope.brand),
    year: scope.year === undefined ? undefined : String(scope.year),
    region: scope.region,
    state: scope.state,
    city: scope.city,
    spec: scope.specialtyGroup,
  };
}

/** Link to a view with a full scope (the target scope replaces the current one) and view params. */
export function hrefFor(view: ViewId, scope: Partial<Scope>, params: Record<string, string | undefined> = {}): string {
  return buildHash(pathForView(view), { ...scopeParams(scope), ...params });
}

export function weightsToParam(w: Weights): string {
  return FACTOR_KEYS.map((k) => String(w[k])).join(',');
}

/** Parse `w=25,20,15,20,12,8`; null unless it is six non negative integers summing to 100. */
export function weightsFromParam(s: string | undefined | null): Weights | null {
  if (!s) return null;
  const parts = s.split(',').map((x) => Number(x));
  if (parts.length !== FACTOR_KEYS.length || parts.some((n) => !Number.isInteger(n) || n < 0)) return null;
  if (parts.reduce((a, b) => a + b, 0) !== 100) return null;
  const w = {} as Weights;
  FACTOR_KEYS.forEach((k, i) => {
    w[k] = parts[i]!;
  });
  return w;
}

export function segmentsToParam(segments: Segment[]): string {
  return segments.join(',');
}

export function segmentsFromParam(s: string | undefined | null): Segment[] {
  if (!s) return [];
  return s.split(',').filter((x): x is Segment => SEGMENT_SET.has(x));
}

/** Uploaded NPI lists cannot live in a URL, so the matched hcp ids stay in this tab's sessionStorage. */
export function saveUploadedList(list: { hcpIds: number[]; label: string }): void {
  try {
    sessionStorage.setItem(UPLOADED_LIST_KEY, JSON.stringify(list));
  } catch {
    /* storage full or blocked: the list still works until reload */
  }
}

export function readUploadedList(): { hcpIds: number[]; label: string } | null {
  try {
    const raw = sessionStorage.getItem(UPLOADED_LIST_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { hcpIds?: unknown; label?: unknown };
    if (!Array.isArray(v.hcpIds) || !v.hcpIds.every((n) => Number.isInteger(n))) return null;
    return { hcpIds: v.hcpIds as number[], label: typeof v.label === 'string' ? v.label : 'Uploaded list' };
  } catch {
    return null;
  }
}

/** Where a next step goes. `send_for_approval` and `none` are handled by the caller (no navigation). */
export function hrefForAction(action: NextStep['action'], current: Scope): string | null {
  switch (action.type) {
    case 'open_call_plan':
      return hrefFor('call-plan', { ...current, ...action.scope }, {
        seg: action.segments?.length ? segmentsToParam(action.segments) : undefined,
      });
    case 'open_hcp':
      return hrefFor('call-plan', current, { hcp: String(action.hcpId) });
    case 'open_drift':
      return hrefFor('drift', current, driftParams(action.list));
    case 'open_what_if':
      return hrefFor('what-if', current, { w: weightsToParam(action.to) });
    case 'send_for_approval':
    case 'none':
      return null;
  }
}

export function driftParams(list: ListSpec): Record<string, string | undefined> {
  if (list.kind === 'deciles') return { base: String(list.baseYear), cut: String(list.minDecile) };
  saveUploadedList({ hcpIds: list.hcpIds, label: list.label ?? 'Uploaded list' });
  return { list: 'upload' };
}

export function askHref(question: string, current: Scope): string {
  return hrefFor('ask', current, { q: question });
}
