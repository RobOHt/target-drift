/** Legend: the mark mirrors the chart (a short line for lines, a square for bars). Text stays in ink. */
export interface LegendItem {
  id: string;
  label: string;
  color: string;
  mark?: 'line' | 'rect' | 'dot';
}

export function Legend({ items, label = 'Legend' }: { items: LegendItem[]; label?: string }) {
  return (
    <ul className="legend" aria-label={label}>
      {items.map((it) => (
        <li key={it.id} className="legend__item">
          <LegendMark color={it.color} mark={it.mark ?? 'rect'} />
          <span>{it.label}</span>
        </li>
      ))}
    </ul>
  );
}

export function LegendMark({ color, mark }: { color: string; mark: 'line' | 'rect' | 'dot' }) {
  if (mark === 'line') {
    return (
      <svg width="16" height="10" aria-hidden="true" className="legend__mark">
        <line x1="1" y1="5" x2="15" y2="5" stroke={color} strokeWidth="2.5" strokeLinecap="round" />
      </svg>
    );
  }
  if (mark === 'dot') {
    return (
      <svg width="10" height="10" aria-hidden="true" className="legend__mark">
        <circle cx="5" cy="5" r="4" fill={color} />
      </svg>
    );
  }
  return (
    <svg width="10" height="10" aria-hidden="true" className="legend__mark">
      <rect x="0" y="0" width="10" height="10" rx="2" fill={color} />
    </svg>
  );
}
