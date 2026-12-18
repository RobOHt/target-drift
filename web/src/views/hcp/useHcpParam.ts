/**
 * The HCP panel lives in the link: `hcp=<hcpId>` on the Drift and Call plan views (web/src/lib/actions.ts).
 * Opening pushes a history entry, so Back closes the panel. Closing a panel this tab opened goes back to
 * that entry (so Back afterwards does not reopen it); closing a panel that arrived in a link pushes the
 * same view without `hcp`.
 */
import { useCallback, useEffect } from 'react';
import { buildHash, parseHash } from '../../state/route';
import { useStore } from '../../state/store';

/** The current link without `hcp`, normalized the way the store writes links. */
function hashWithoutHcp(hash: string): string {
  const { path, params } = parseHash(hash);
  delete params.hcp;
  return buildHash(path, params);
}

/** The link the open panel was opened from, when this tab opened it (one panel is open at a time). */
let openedFrom: string | null = null;

export function parseHcpId(raw: string | undefined): number | null {
  if (!raw || !/^\d{1,10}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

export function useHcpParam() {
  const store = useStore();
  const raw = store.state.params.hcp;
  const hcpId = parseHcpId(raw);

  useEffect(() => {
    if (hcpId === null) openedFrom = null;
  }, [hcpId]);

  // A malformed id in the link is dropped in place, like any other invalid parameter.
  useEffect(() => {
    if (raw !== undefined && hcpId === null) store.setParams({ hcp: null }, 'replace');
  }, [raw, hcpId, store]);

  const open = useCallback(
    (id: number) => {
      if (id === hcpId) return;
      openedFrom = hashWithoutHcp(window.location.hash);
      store.setParams({ hcp: String(id) }, 'push');
    },
    [store, hcpId],
  );

  const close = useCallback(() => {
    const from = openedFrom;
    openedFrom = null;
    if (from !== null && from === hashWithoutHcp(window.location.hash)) window.history.back();
    else store.setParams({ hcp: null }, 'push');
  }, [store]);

  /** A shareable link to this view with the panel open on `id`. */
  const href = useCallback(
    (id: number) => store.hrefFor(store.state.view, { ...store.state.params, hcp: String(id) }),
    [store],
  );

  return { hcpId, open, close, href };
}

/** Follow a link that opens the panel through `open`, unless the user asked for a new tab or window. */
export function opensInPlace(e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}
