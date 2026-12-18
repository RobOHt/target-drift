/**
 * Tooltip for a single trigger (a button, an icon, a truncated label). Shows on hover and keyboard focus,
 * hides on Escape, stays open while the pointer is over it (WCAG 1.4.13). The text is also the trigger's
 * accessible description.
 */
import { cloneElement, type ReactElement, type ReactNode, useId, useRef, useState } from 'react';

export function Tooltip({
  content,
  children,
  placement = 'top',
  delay = 300,
}: {
  content: ReactNode;
  children: ReactElement<{ 'aria-describedby'?: string }>;
  placement?: 'top' | 'bottom';
  delay?: number;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const show = (now = false) => {
    window.clearTimeout(timer.current);
    if (now) setOpen(true);
    else timer.current = window.setTimeout(() => setOpen(true), delay);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setOpen(false);
  };

  const existing = children.props['aria-describedby'];
  const trigger = cloneElement(children, {
    'aria-describedby': existing ? `${existing} ${id}` : id,
  });

  return (
    <span
      className="tt"
      onMouseEnter={() => show()}
      onMouseLeave={hide}
      onFocus={(e) => {
        if ((e.target as HTMLElement).matches(':focus-visible')) show(true);
      }}
      onBlur={hide}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          hide();
        }
      }}
    >
      {trigger}
      <span role="tooltip" id={id} className={`tt__bubble tt__bubble--${placement}`} hidden={!open}>
        {content}
      </span>
    </span>
  );
}
