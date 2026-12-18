/**
 * Editable combobox with a grouped listbox popup (WAI-ARIA 1.2 combobox pattern, list autocomplete,
 * manual selection). Keyboard: Down and Up open and move, Enter selects, Escape closes and restores,
 * Alt+Down opens, Tab leaves without changing the value. Typing filters; results are announced.
 */
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { int } from '../lib/format';
import { Icon, type IconName } from './Icon';

export interface ComboOption {
  id: string;
  label: string;
  detail?: string;
}

export interface ComboGroup {
  id: string;
  label: string;
  /** keep the group name for screen readers only (a one item group needs no visible header) */
  hideLabel?: boolean;
  options: ComboOption[];
  /** matches not shown */
  more?: number;
  /** a line of text under the group, e.g. "Cities are still loading." */
  note?: string;
}

export interface ComboboxProps {
  label: string;
  hideLabel?: boolean;
  /** id of the selected option */
  value: string;
  /** text shown in the input when not typing */
  valueLabel: string;
  search: (query: string) => ComboGroup[];
  onSelect: (id: string) => void;
  placeholder?: string;
  icon?: IconName;
  size?: 'sm' | 'md';
  layout?: 'stacked' | 'inline' | 'inset';
  className?: string;
  testId?: string;
  /** width of the popup in px (defaults to the input width, at least 320) */
  popupWidth?: number;
}

export function Combobox({
  label,
  hideLabel,
  value,
  valueLabel,
  search,
  onSelect,
  placeholder = 'Search',
  icon,
  size = 'md',
  layout = 'stacked',
  className,
  testId,
  popupWidth,
}: ComboboxProps) {
  const uid = useId();
  const inputId = `cbx-${uid}`;
  const listId = `${inputId}-list`;
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(-1);
  const [announce, setAnnounce] = useState('');

  const groups = useMemo(() => (open ? search(typed ? query : '') : []), [open, typed, query, search]);
  const flat = useMemo(() => groups.flatMap((g) => g.options), [groups]);
  const optId = (i: number) => `${listId}-o${i}`;

  // Announce result counts while typing.
  useEffect(() => {
    if (!open || !typed) return;
    const shown = flat.length;
    const more = groups.reduce((a, g) => a + (g.more ?? 0), 0);
    const t = window.setTimeout(() => {
      setAnnounce(
        shown === 0
          ? 'No matches.'
          : `${int(shown)} ${shown === 1 ? 'match' : 'matches'} shown${more ? `, ${int(more)} more` : ''}.`,
      );
    }, 250);
    return () => window.clearTimeout(t);
  }, [open, typed, flat.length, groups]);

  // Keep the active option in view.
  useEffect(() => {
    if (!open || active < 0) return;
    const el = document.getElementById(optId(active));
    el?.scrollIntoView({ block: 'nearest' });
    // optId only depends on ids that never change for this instance.
  }, [active, open]);

  function openList(activeTo: 'selected' | 'first' | 'last' | 'none' = 'selected') {
    const all = search('').flatMap((g) => g.options);
    setTyped(false);
    setQuery('');
    setOpen(true);
    if (activeTo === 'none') setActive(-1);
    else if (activeTo === 'first') setActive(0);
    else if (activeTo === 'last') setActive(all.length - 1);
    else setActive(Math.max(0, all.findIndex((o) => o.id === value)));
  }

  function close(restore = true) {
    setOpen(false);
    setActive(-1);
    if (restore) {
      setTyped(false);
      setQuery('');
    }
  }

  function choose(o: ComboOption | undefined) {
    if (!o) return;
    onSelect(o.id);
    setOpen(false);
    setTyped(false);
    setQuery('');
    setActive(-1);
    setAnnounce(`${o.label} selected.`);
    // Select the shown label so the next keystrokes replace it.
    requestAnimationFrame(() => {
      if (document.activeElement === inputRef.current) inputRef.current?.select();
    });
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const n = flat.length;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (!open) openList(e.altKey ? 'none' : 'selected');
        else if (!e.altKey && n > 0) setActive((a) => (a + 1) % n);
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (e.altKey) {
          if (open) close();
        } else if (!open) openList('selected');
        else if (n > 0) setActive((a) => (a <= 0 ? n - 1 : a - 1));
        break;
      case 'PageDown':
        if (open && n > 0) {
          e.preventDefault();
          setActive((a) => Math.min(n - 1, a + 8));
        }
        break;
      case 'PageUp':
        if (open && n > 0) {
          e.preventDefault();
          setActive((a) => Math.max(0, a - 8));
        }
        break;
      case 'Enter':
        if (open) {
          e.preventDefault();
          if (active >= 0) choose(flat[active]);
          else if (typed && n > 0) choose(flat[0]);
        }
        break;
      case 'Escape':
        if (open || typed) {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
        break;
      case 'Tab':
        if (open) close();
        break;
      default:
        break;
    }
  }

  const shownText = typed ? query : valueLabel;
  const activeId = open && active >= 0 && active < flat.length ? optId(active) : undefined;
  let flatIndex = -1;

  return (
    <div
      className={['field', `field--${layout}`, 'cbx', `cbx--${size}`, className ?? ''].filter(Boolean).join(' ')}
      data-open={open || undefined}
    >
      <label htmlFor={inputId} className={hideLabel ? 'visually-hidden' : 'field__label'}>
        {label}
      </label>
      <div className="cbx__control">
        {icon ? <Icon name={icon} className="cbx__icon" /> : null}
        <input
          ref={inputRef}
          id={inputId}
          className="cbx__input"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={activeId}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={placeholder}
          value={shownText}
          data-testid={testId}
          onChange={(e) => {
            setQuery(e.target.value);
            setTyped(true);
            setOpen(true);
            setActive(e.target.value.trim() ? 0 : -1);
          }}
          onFocus={(e) => e.currentTarget.select()}
          onClick={() => {
            if (!open) openList('selected');
          }}
          onBlur={(e) => {
            const next = e.relatedTarget as Node | null;
            if (next && listRef.current?.contains(next)) return;
            close();
          }}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          className="cbx__toggle"
          tabIndex={-1}
          aria-label={open ? `Close ${label} list` : `Open ${label} list`}
          aria-expanded={open}
          aria-controls={listId}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (open) close();
            else {
              inputRef.current?.focus();
              openList('selected');
            }
          }}
        >
          <Icon name="chevron-down" />
        </button>
      </div>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={label}
        className="cbx__popup"
        hidden={!open}
        style={popupWidth ? { width: popupWidth } : undefined}
        onMouseDown={(e) => e.preventDefault()}
      >
        {open && flat.length === 0 ? (
          <div className="cbx__empty" role="presentation">
            No matches for “{query.trim()}”.
          </div>
        ) : null}
        {groups.map((g) => {
          const gid = `${listId}-g-${g.id}`;
          return (
            <div key={g.id} role="group" aria-labelledby={gid} className="cbx__group">
              <div id={gid} role="presentation" className={g.hideLabel ? 'visually-hidden' : 'cbx__group-label'}>
                {g.label}
              </div>
              {g.options.map((o) => {
                flatIndex += 1;
                const i = flatIndex;
                const selected = o.id === value;
                return (
                  <div
                    key={o.id}
                    id={optId(i)}
                    role="option"
                    aria-selected={i === active}
                    data-selected={selected || undefined}
                    className="cbx__option"
                    onMouseMove={() => {
                      if (active !== i) setActive(i);
                    }}
                    onClick={() => choose(o)}
                  >
                    <span className="cbx__option-text">
                      <span className="cbx__option-label">{o.label}</span>
                      {o.detail ? <span className="cbx__option-detail">{o.detail}</span> : null}
                    </span>
                    {selected ? <Icon name="check" className="cbx__check" /> : null}
                    {selected ? <span className="visually-hidden">, current</span> : null}
                  </div>
                );
              })}
              {g.more ? (
                <div role="presentation" className="cbx__more">
                  {int(g.more)} more. Type to narrow the list.
                </div>
              ) : null}
              {g.note ? (
                <div role="presentation" className="cbx__more">
                  {g.note}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announce}
      </div>
    </div>
  );
}
