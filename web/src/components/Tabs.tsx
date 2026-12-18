/**
 * In-page tabs (WAI-ARIA tabs pattern): roving tabindex, Left/Right and Home/End move between tabs,
 * selection follows focus. Top level navigation uses links instead (see TopBar), because each view has a URL.
 */
import { type KeyboardEvent, type ReactNode, useId, useRef } from 'react';

export interface TabItem {
  id: string;
  label: string;
  /** small count after the label */
  count?: number;
  disabled?: boolean;
}

export interface TabsProps {
  label: string;
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  /** panel content for the selected tab */
  children?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
}

export function Tabs({ label, items, value, onChange, children, size = 'md', className }: TabsProps) {
  const uid = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const enabled = items.map((t, i) => (t.disabled ? -1 : i)).filter((i) => i >= 0);

  function move(e: KeyboardEvent<HTMLDivElement>) {
    const current = items.findIndex((t) => t.id === value);
    const pos = enabled.indexOf(current);
    let next = -1;
    if (e.key === 'ArrowRight') next = enabled[(pos + 1) % enabled.length] ?? -1;
    else if (e.key === 'ArrowLeft') next = enabled[(pos - 1 + enabled.length) % enabled.length] ?? -1;
    else if (e.key === 'Home') next = enabled[0] ?? -1;
    else if (e.key === 'End') next = enabled[enabled.length - 1] ?? -1;
    if (next < 0) return;
    e.preventDefault();
    const item = items[next];
    if (!item) return;
    onChange(item.id);
    refs.current[next]?.focus();
  }

  const tabId = (id: string) => `${uid}-tab-${id}`;
  const panelId = (id: string) => `${uid}-panel-${id}`;

  return (
    <div className={['tabs', `tabs--${size}`, className ?? ''].filter(Boolean).join(' ')}>
      <div role="tablist" aria-label={label} className="tabs__list" onKeyDown={move}>
        {items.map((t, i) => {
          const selected = t.id === value;
          return (
            <button
              key={t.id}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={tabId(t.id)}
              aria-selected={selected}
              aria-controls={panelId(t.id)}
              tabIndex={selected ? 0 : -1}
              disabled={t.disabled}
              className="tabs__tab"
              onClick={() => onChange(t.id)}
            >
              {t.label}
              {t.count !== undefined ? <span className="tabs__count">{t.count}</span> : null}
            </button>
          );
        })}
      </div>
      {children !== undefined ? (
        <div role="tabpanel" id={panelId(value)} aria-labelledby={tabId(value)} className="tabs__panel" tabIndex={0}>
          {children}
        </div>
      ) : null}
    </div>
  );
}
