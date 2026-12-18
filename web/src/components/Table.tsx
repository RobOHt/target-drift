/**
 * Virtualized data table (ARIA grid with row focus).
 *
 * - Only visible rows are in the DOM (@tanstack/react-virtual), so 200,000 rows scroll smoothly.
 * - Sticky header; sortable columns with aria-sort; controlled (server side) or local sorting.
 * - Keyboard: Tab enters at the active row; Up/Down, PageUp/PageDown, Home/End move; Enter or Space opens.
 *   The focused row is always kept rendered, so focus is never lost while scrolling.
 * - Rows that are not loaded yet (undefined) render as skeletons; `onRangeChange` asks for them.
 * - On narrow screens rows render as cards (same keyboard model, list semantics).
 */
import { defaultRangeExtractor, type Range, useVirtualizer } from '@tanstack/react-virtual';
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { NARROW_QUERY, useMediaQuery } from '../lib/hooks';
import { Icon } from './Icon';
import { Skeleton } from './Skeleton';

export type SortDir = 'asc' | 'desc';
export type SortState = { id: string; dir: SortDir } | null;

export interface Column<T> {
  id: string;
  header: string;
  /** longer description shown as the header tooltip */
  title?: string;
  /** CSS grid track, e.g. "64px", "minmax(180px, 2fr)" */
  width: string;
  align?: 'left' | 'right' | 'center';
  sortable?: boolean;
  /** first direction when the column becomes the sort key (numbers usually start descending) */
  defaultDir?: SortDir;
  /** value for local sorting */
  sortValue?: (row: T) => number | string | null;
  render: (row: T, index: number) => ReactNode;
  /** role in the card layout */
  card?: 'title' | 'meta' | 'field' | 'hidden';
}

export interface TableProps<T> {
  label: string;
  columns: Column<T>[];
  rows: readonly (T | undefined)[];
  /** total rows when rows load in pages; defaults to rows.length */
  rowCount?: number;
  getRowKey: (row: T | undefined, index: number) => string | number;
  rowHeight?: number;
  /** viewport height, px or any CSS length */
  height?: number | string;
  sort?: SortState;
  defaultSort?: SortState;
  onSortChange?: (s: SortState) => void;
  onRowActivate?: (row: T, index: number) => void;
  /** key of the row shown in a side panel; marks it aria-selected */
  selectedKey?: string | number | null;
  onRangeChange?: (start: number, end: number) => void;
  loading?: boolean;
  empty?: ReactNode;
  /** minimum grid width before the table scrolls sideways */
  minWidth?: number;
  cards?: 'auto' | 'never' | 'always';
  testId?: string;
}

const HEADER_H = 40;

function compare(a: number | string | null, b: number | string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

export function Table<T>(props: TableProps<T>) {
  const {
    columns,
    rows,
    sort: controlledSort,
    defaultSort = null,
    onSortChange,
    cards = 'auto',
    loading,
    empty,
  } = props;
  const narrow = useMediaQuery(NARROW_QUERY);
  const asCards = cards === 'always' || (cards === 'auto' && narrow);
  const [localSort, setLocalSort] = useState<SortState>(defaultSort);
  const sort = controlledSort !== undefined ? controlledSort : localSort;

  const sorted = useMemo(() => {
    if (onSortChange || !sort) return rows;
    const col = columns.find((c) => c.id === sort.id);
    if (!col?.sortValue || rows.some((r) => r === undefined)) return rows;
    const get = col.sortValue;
    const withIndex = rows.map((r, i) => ({ r: r as T, i }));
    withIndex.sort((x, y) => {
      const c = compare(get(x.r), get(y.r));
      return (sort.dir === 'asc' ? c : -c) || x.i - y.i;
    });
    return withIndex.map((x) => x.r);
  }, [rows, columns, sort, onSortChange]);

  const setSort = (s: SortState) => {
    if (onSortChange) onSortChange(s);
    else setLocalSort(s);
  };

  const count = props.rowCount ?? sorted.length;
  const height = props.height ?? 480;

  if (loading && count === 0) {
    return <TableSkeleton {...props} height={height} asCards={asCards} />;
  }
  if (count === 0) {
    return (
      <div className="dtable dtable--empty" data-testid={props.testId}>
        {empty ?? <p className="dtable__empty-text">No rows.</p>}
      </div>
    );
  }
  return asCards ? (
    <CardList {...props} rows={sorted} count={count} height={height} />
  ) : (
    <Grid {...props} rows={sorted} count={count} height={height} sort={sort} setSort={setSort} />
  );
}

type InnerProps<T> = TableProps<T> & { count: number; height: number | string };

/** Shared keyboard and focus model for grid rows and cards. */
function useRowNavigation<T>(
  count: number,
  rows: readonly (T | undefined)[],
  onRowActivate: TableProps<T>['onRowActivate'],
) {
  const [active, setActive] = useState(0);
  const pendingFocus = useRef(false);
  const rowEls = useRef(new Map<number, HTMLElement>());

  useEffect(() => {
    if (active > count - 1) setActive(Math.max(0, count - 1));
  }, [count, active]);

  const register = useCallback((index: number, el: HTMLElement | null) => {
    if (el) rowEls.current.set(index, el);
    else rowEls.current.delete(index);
  }, []);

  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    const el = rowEls.current.get(active);
    if (el) {
      el.focus({ preventScroll: true });
      pendingFocus.current = false;
    }
  });

  const activate = (index: number) => {
    const row = rows[index];
    if (row !== undefined) onRowActivate?.(row, index);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>, pageSize: number, scrollTo: (i: number) => void) => {
    const target = e.target as HTMLElement;
    const index = Number(target.dataset.rowIndex);
    if (!Number.isFinite(index)) return;
    let next = -1;
    switch (e.key) {
      case 'ArrowDown':
        next = Math.min(count - 1, index + 1);
        break;
      case 'ArrowUp':
        next = Math.max(0, index - 1);
        break;
      case 'PageDown':
        next = Math.min(count - 1, index + pageSize);
        break;
      case 'PageUp':
        next = Math.max(0, index - pageSize);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = count - 1;
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        activate(index);
        return;
      default:
        return;
    }
    e.preventDefault();
    if (next === index) return;
    pendingFocus.current = true;
    setActive(next);
    scrollTo(next);
  };

  return { active, setActive, register, onKeyDown, activate };
}

function Grid<T>({
  label,
  columns,
  rows,
  count,
  getRowKey,
  rowHeight = 44,
  height,
  sort,
  setSort,
  onRowActivate,
  selectedKey,
  onRangeChange,
  loading,
  minWidth,
  testId,
}: InnerProps<T> & { sort: SortState; setSort: (s: SortState) => void }) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const nav = useRowNavigation(count, rows, onRowActivate);
  const activeRef = useRef(nav.active);
  activeRef.current = nav.active;

  const rangeExtractor = useCallback((range: Range) => {
    const base = defaultRangeExtractor(range);
    const a = activeRef.current;
    if (a >= 0 && a < range.count && !base.includes(a)) return [...base, a].sort((x, y) => x - y);
    return base;
  }, []);

  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => viewportRef.current,
    estimateSize: () => rowHeight,
    overscan: 10,
    scrollMargin: HEADER_H,
    scrollPaddingStart: HEADER_H,
    rangeExtractor,
    getItemKey: (i) => getRowKey(rows[i], i),
  });

  const items = virtualizer.getVirtualItems();
  const first = items[0]?.index ?? 0;
  const last = items[items.length - 1]?.index ?? 0;
  useEffect(() => {
    onRangeChange?.(first, last);
  }, [first, last, onRangeChange]);

  const template = columns.map((c) => c.width).join(' ');
  const viewportRows = typeof height === 'number' ? Math.max(1, Math.floor((height - HEADER_H) / rowHeight) - 1) : 10;
  const scrollTo = (i: number) => virtualizer.scrollToIndex(i, { align: 'auto' });

  return (
    <div
      ref={viewportRef}
      className="dtable"
      style={{ height, ['--row-h' as string]: `${rowHeight}px`, ['--header-h' as string]: `${HEADER_H}px` }}
      data-testid={testId}
    >
      <div
        role="grid"
        aria-label={label}
        aria-rowcount={count + 1}
        aria-colcount={columns.length}
        aria-busy={loading || undefined}
        className="dtable__grid"
        style={minWidth ? { minWidth: `max(100%, ${minWidth}px)` } : undefined}
      >
        <div role="rowgroup" className="dtable__head">
          <div role="row" aria-rowindex={1} className="dtable__row dtable__row--head" style={{ gridTemplateColumns: template }}>
            {columns.map((c, ci) => {
              const sorted = sort?.id === c.id ? sort.dir : null;
              return (
                <div
                  key={c.id}
                  role="columnheader"
                  aria-colindex={ci + 1}
                  aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : c.sortable ? 'none' : undefined}
                  className={`dtable__th dtable__cell--${c.align ?? 'left'}`}
                  title={c.title}
                >
                  {c.sortable ? (
                    <button
                      type="button"
                      className="dtable__sort"
                      data-active={sorted ? true : undefined}
                      onClick={() => {
                        const dir: SortDir = sorted ? (sorted === 'asc' ? 'desc' : 'asc') : (c.defaultDir ?? 'desc');
                        setSort({ id: c.id, dir });
                      }}
                    >
                      <span>{c.header}</span>
                      <Icon name={sorted === 'asc' ? 'sort-asc' : sorted === 'desc' ? 'sort-desc' : 'sort'} size={14} />
                    </button>
                  ) : (
                    <span>{c.header}</span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        <div
          role="rowgroup"
          className="dtable__body"
          style={{ height: virtualizer.getTotalSize() }}
          onKeyDown={(e) => nav.onKeyDown(e, viewportRows, scrollTo)}
        >
          {items.map((item) => {
            const i = item.index;
            const row = rows[i];
            const key = getRowKey(row, i);
            const selected = selectedKey !== undefined && selectedKey !== null ? key === selectedKey : undefined;
            return (
              <div
                key={item.key}
                ref={(el) => nav.register(i, el)}
                role="row"
                aria-rowindex={i + 2}
                aria-selected={selected}
                data-row-index={i}
                tabIndex={i === nav.active ? 0 : -1}
                className="dtable__row"
                data-selected={selected || undefined}
                style={{ gridTemplateColumns: template, transform: `translateY(${item.start - HEADER_H}px)`, height: rowHeight }}
                onFocus={() => {
                  if (nav.active !== i) nav.setActive(i);
                }}
                onClick={() => {
                  nav.setActive(i);
                  nav.activate(i);
                }}
              >
                {columns.map((c, ci) => (
                  <div key={c.id} role="gridcell" aria-colindex={ci + 1} className={`dtable__cell dtable__cell--${c.align ?? 'left'}`}>
                    {row === undefined ? <Skeleton width={c.align === 'right' ? '50%' : '80%'} /> : c.render(row, i)}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function CardList<T>({
  label,
  columns,
  rows,
  count,
  getRowKey,
  height,
  onRowActivate,
  selectedKey,
  onRangeChange,
  loading,
  testId,
}: InnerProps<T>) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const nav = useRowNavigation(count, rows, onRowActivate);
  const activeRef = useRef(nav.active);
  activeRef.current = nav.active;
  const rangeExtractor = useCallback((range: Range) => {
    const base = defaultRangeExtractor(range);
    const a = activeRef.current;
    if (a >= 0 && a < range.count && !base.includes(a)) return [...base, a].sort((x, y) => x - y);
    return base;
  }, []);
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => viewportRef.current,
    estimateSize: () => 132,
    overscan: 4,
    gap: 8,
    rangeExtractor,
    getItemKey: (i) => getRowKey(rows[i], i),
  });
  const items = virtualizer.getVirtualItems();
  const first = items[0]?.index ?? 0;
  const last = items[items.length - 1]?.index ?? 0;
  useEffect(() => {
    onRangeChange?.(first, last);
  }, [first, last, onRangeChange]);

  const title = columns.filter((c) => c.card === 'title');
  const meta = columns.filter((c) => c.card === 'meta');
  const fields = columns.filter((c) => (c.card ?? 'field') === 'field');
  const scrollTo = (i: number) => virtualizer.scrollToIndex(i, { align: 'auto' });

  return (
    <div ref={viewportRef} className="dtable dtable--cards" style={{ height }} data-testid={testId}>
      <div
        role="list"
        aria-label={label}
        aria-busy={loading || undefined}
        className="dtable__cards"
        style={{ height: virtualizer.getTotalSize() }}
        onKeyDown={(e) => nav.onKeyDown(e, 3, scrollTo)}
      >
        {items.map((item) => {
          const i = item.index;
          const row = rows[i];
          const key = getRowKey(row, i);
          const selected = selectedKey !== undefined && selectedKey !== null && key === selectedKey;
          return (
            <div
              key={item.key}
              ref={(el) => {
                nav.register(i, el);
                if (el) virtualizer.measureElement(el);
              }}
              role="listitem"
              data-index={i}
              data-row-index={i}
              tabIndex={i === nav.active ? 0 : -1}
              aria-current={selected || undefined}
              className="dcard"
              data-selected={selected || undefined}
              style={{ transform: `translateY(${item.start}px)` }}
              onFocus={() => {
                if (nav.active !== i) nav.setActive(i);
              }}
              onClick={() => {
                nav.setActive(i);
                nav.activate(i);
              }}
            >
              {row === undefined ? (
                <div className="dcard__loading">
                  <Skeleton width="50%" height={16} />
                  <Skeleton width="80%" />
                  <Skeleton width="70%" />
                </div>
              ) : (
                <>
                  <div className="dcard__head">
                    {title.map((c) => (
                      <div key={c.id} className="dcard__title">
                        {c.render(row, i)}
                      </div>
                    ))}
                    {meta.length ? (
                      <div className="dcard__metas">
                        {meta.map((c) => (
                          <div key={c.id} className="dcard__meta">
                            <span className="dcard__meta-label">{c.header}</span>
                            {c.render(row, i)}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <dl className="dcard__fields">
                    {fields.map((c) => (
                      <div key={c.id} className="dcard__field">
                        <dt>{c.header}</dt>
                        <dd>{c.render(row, i)}</dd>
                      </div>
                    ))}
                  </dl>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TableSkeleton<T>({
  columns,
  label,
  height,
  rowHeight = 44,
  asCards,
  testId,
}: TableProps<T> & { height: number | string; asCards: boolean }) {
  const n = 8;
  if (asCards) {
    return (
      <div className="dtable dtable--cards" style={{ height }} data-testid={testId} aria-busy="true" aria-label={label}>
        <div className="dtable__cards dtable__cards--static">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="dcard">
              <div className="dcard__loading">
                <Skeleton width="50%" height={16} />
                <Skeleton width="80%" />
                <Skeleton width="70%" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }
  const template = columns.map((c) => c.width).join(' ');
  return (
    <div className="dtable" style={{ height }} data-testid={testId} role="status" aria-label={`${label}: loading`}>
      <div className="dtable__grid">
        <div className="dtable__head">
          <div className="dtable__row dtable__row--head" style={{ gridTemplateColumns: template }}>
            {columns.map((c) => (
              <div key={c.id} className={`dtable__th dtable__cell--${c.align ?? 'left'}`}>
                <span>{c.header}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="dtable__body dtable__body--static">
          {Array.from({ length: n }, (_, i) => (
            <div key={i} className="dtable__row dtable__row--static" style={{ gridTemplateColumns: template, height: rowHeight }}>
              {columns.map((c) => (
                <div key={c.id} className={`dtable__cell dtable__cell--${c.align ?? 'left'}`}>
                  <Skeleton width={c.align === 'right' ? '50%' : '75%'} />
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
