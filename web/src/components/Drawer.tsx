/**
 * Side drawer on a native modal <dialog>: the page behind is inert, Tab cycles inside, Escape closes,
 * and focus returns to the element that opened it.
 */
import { type ReactNode, type RefObject, useEffect, useId, useRef } from 'react';
import { IconButton } from './Button';

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** short line under the title */
  subtitle?: ReactNode;
  side?: 'right' | 'left';
  width?: number;
  children: ReactNode;
  footer?: ReactNode;
  /** element to focus first; defaults to the first focusable element in the body, then the close button */
  initialFocus?: RefObject<HTMLElement | null>;
  testId?: string;
  className?: string;
}

const FOCUSABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, iframe, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute('hidden') && el.getClientRects().length > 0 && !el.closest('[inert]'),
  );
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  side = 'right',
  width = 480,
  children,
  footer,
  initialFocus,
  testId,
  className,
}: DrawerProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dlg.showModal();
      document.documentElement.classList.add('has-modal');
      const target =
        initialFocus?.current ?? (bodyRef.current ? focusables(bodyRef.current)[0] : undefined) ?? focusables(dlg)[0];
      target?.focus();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open, initialFocus]);

  // Restore focus and page scroll when the dialog closes for any reason.
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    const onClosed = () => {
      document.documentElement.classList.remove('has-modal');
      const back = returnTo.current;
      returnTo.current = null;
      if (back && document.contains(back)) back.focus();
    };
    const onCancel = (e: Event) => {
      // Escape: let React state drive closing.
      e.preventDefault();
      onCloseRef.current();
    };
    dlg.addEventListener('close', onClosed);
    dlg.addEventListener('cancel', onCancel);
    return () => {
      dlg.removeEventListener('close', onClosed);
      dlg.removeEventListener('cancel', onCancel);
    };
  }, []);

  // Close an open dialog on unmount.
  useEffect(
    () => () => {
      if (ref.current?.open) ref.current.close();
      document.documentElement.classList.remove('has-modal');
    },
    [],
  );

  return (
    <dialog
      ref={ref}
      className={['drawer', `drawer--${side}`, className ?? ''].filter(Boolean).join(' ')}
      aria-labelledby={titleId}
      data-testid={testId}
      style={{ ['--drawer-w' as string]: `${width}px` }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
          return;
        }
        if (e.key !== 'Tab' || !ref.current) return;
        const items = focusables(ref.current);
        if (items.length === 0) {
          e.preventDefault();
          return;
        }
        const first = items[0]!;
        const last = items[items.length - 1]!;
        const activeEl = document.activeElement;
        if (e.shiftKey && (activeEl === first || !ref.current.contains(activeEl))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (activeEl === last || !ref.current.contains(activeEl))) {
          e.preventDefault();
          first.focus();
        }
      }}
      onMouseDown={(e) => {
        // A press on the backdrop (the dialog element itself, outside its panel) closes.
        if (e.target === ref.current) onClose();
      }}
    >
      {open ? (
        <div className="drawer__panel">
          <header className="drawer__header">
            <div className="drawer__titles">
              <h2 id={titleId} className="drawer__title">
                {title}
              </h2>
              {subtitle ? <div className="drawer__subtitle">{subtitle}</div> : null}
            </div>
            <IconButton icon="close" label={`Close ${title}`} onClick={onClose} />
          </header>
          <div ref={bodyRef} className="drawer__body">
            {children}
          </div>
          {footer ? <footer className="drawer__footer">{footer}</footer> : null}
        </div>
      ) : null}
    </dialog>
  );
}
