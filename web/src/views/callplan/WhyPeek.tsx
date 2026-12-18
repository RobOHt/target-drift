/**
 * The full "why" text for a row whose text is clamped to two lines: shown on hover over the why cell, and
 * when a row gets keyboard focus. It floats outside the table's scroll box (a portal with fixed position),
 * so it is never clipped; it stays open while the pointer is over it and closes on Escape (WCAG 1.4.13).
 * Screen readers already get the full text from the cell (the clamp is visual only), so it is aria-hidden.
 */
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CallPlanRow } from '../../../../src/engine/types';
import { Tag } from '../../components/Tag';
import { KIND_LABEL } from '../../lib/definitions';

interface Peek {
  index: number;
  top: number;
  left: number;
  width: number;
  above: boolean;
}

const GAP = 4;
const HIDE_DELAY = 150;

function isClamped(el: Element | null): boolean {
  return !!el && el.scrollHeight > el.clientHeight + 1;
}

export function WhyPeek({ container, rows }: { container: RefObject<HTMLElement | null>; rows: readonly (CallPlanRow | undefined)[] }) {
  const [peek, setPeek] = useState<Peek | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const cancelHide = useCallback(() => window.clearTimeout(timer.current), []);
  const hideNow = useCallback(() => {
    window.clearTimeout(timer.current);
    setPeek(null);
  }, []);
  const hideSoon = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setPeek(null), HIDE_DELAY);
  }, []);

  useEffect(() => {
    const root = container.current;
    if (!root) return;

    const show = (why: Element | null) => {
      cancelHide();
      const rowEl = why?.closest<HTMLElement>('[data-row-index]');
      if (!why || !rowEl || !isClamped(why.querySelector('.why__text'))) {
        setPeek(null);
        return;
      }
      const index = Number(rowEl.dataset.rowIndex);
      const r = why.getBoundingClientRect();
      const width = Math.min(Math.max(r.width + 24, 340), window.innerWidth - 16);
      const left = Math.max(8, Math.min(r.left - 12, window.innerWidth - width - 8));
      const above = r.bottom + 170 > window.innerHeight && r.top > 190;
      setPeek((p) =>
        p && p.index === index && p.above === above && Math.abs(p.left - left) < 1 ? p : { index, left, width, above, top: above ? r.top - GAP : r.bottom + GAP },
      );
    };

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const why = (e.target as Element | null)?.closest?.('.why') ?? null;
      if (why) show(why);
      else hideSoon();
    };
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t?.dataset?.rowIndex || !t.matches(':focus-visible')) return;
      show(t.querySelector('.why'));
    };
    const onFocusOut = (e: FocusEvent) => {
      if (!root.contains(e.relatedTarget as Node | null)) hideNow();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hideNow();
    };

    root.addEventListener('pointerover', onOver);
    root.addEventListener('pointerleave', hideSoon);
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    root.addEventListener('keydown', onKey);
    window.addEventListener('scroll', hideNow, true);
    window.addEventListener('resize', hideNow);
    return () => {
      window.clearTimeout(timer.current);
      root.removeEventListener('pointerover', onOver);
      root.removeEventListener('pointerleave', hideSoon);
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
      root.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', hideNow, true);
      window.removeEventListener('resize', hideNow);
    };
  }, [container, cancelHide, hideNow, hideSoon]);

  // Escape anywhere closes it (focus may be outside the table while the pointer hovers).
  useEffect(() => {
    if (!peek) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hideNow();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [peek, hideNow]);

  const row = peek ? rows[peek.index] : undefined;
  if (!peek || !row) return null;
  return createPortal(
    <div
      className={peek.above ? 'why-peek why-peek--above' : 'why-peek'}
      style={{ left: peek.left, width: peek.width, ...(peek.above ? { bottom: window.innerHeight - peek.top } : { top: peek.top }) }}
      aria-hidden="true"
      data-testid="why-peek"
      onPointerEnter={cancelHide}
      onPointerLeave={hideSoon}
    >
      <div className="why-peek__head">
        <Tag kind={row.reason.kind} size="sm">
          {KIND_LABEL[row.reason.kind]}
        </Tag>
        <span className="why-peek__title">{row.reason.title}</span>
      </div>
      <p className="why-peek__text">{row.reason.text}</p>
    </div>,
    document.body,
  );
}
