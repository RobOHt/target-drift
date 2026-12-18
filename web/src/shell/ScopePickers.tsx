/** Brand, year and territory pickers. Controlled, so the top bar, the mobile menu and the gallery share them. */
import { useCallback } from 'react';
import type { DataMeta } from '../../../src/engine/types';
import { Combobox, type ComboGroup } from '../components/Combobox';
import { Select, type SelectGroup } from '../components/Select';
import { searchTerritories, type Territory, type TerritoryIndex, territoryId, territoryLabel } from '../lib/territory';

type Layout = 'inset' | 'stacked';

/** Products grouped for the picker: the four largest by claims in the year first. */
export function brandGroups(meta: DataMeta, year: number): SelectGroup[] {
  const y = String(year);
  const sorted = [...meta.products].sort(
    (a, b) => (b.byYear[y]?.claims ?? 0) - (a.byYear[y]?.claims ?? 0) || a.name.localeCompare(b.name),
  );
  const label = (p: DataMeta['products'][number]) => {
    const c = p.byYear[y]?.claims ?? 0;
    return c > 0 ? p.name : `${p.name} (no visible claims in ${year})`;
  };
  const top = sorted.slice(0, 4);
  const rest = sorted.slice(4);
  return [
    { label: `Largest in ${year}`, options: top.map((p) => ({ value: String(p.id), label: label(p) })) },
    { label: 'Other products', options: rest.map((p) => ({ value: String(p.id), label: label(p) })) },
  ];
}

export function BrandPicker({
  meta,
  brand,
  year,
  onChange,
  layout = 'inset',
  testId = 'brand-picker',
}: {
  meta: DataMeta;
  brand: number;
  year: number;
  onChange: (brand: number) => void;
  layout?: Layout;
  testId?: string;
}) {
  return (
    <Select
      label="Brand"
      layout={layout}
      className="scope-brand"
      value={String(brand)}
      groups={brandGroups(meta, year)}
      onChange={(v) => onChange(Number(v))}
      testId={testId}
    />
  );
}

export function YearPicker({
  years,
  year,
  onChange,
  layout = 'inset',
  testId = 'year-picker',
}: {
  years: number[];
  year: number;
  onChange: (year: number) => void;
  layout?: Layout;
  testId?: string;
}) {
  return (
    <Select
      label="Year"
      layout={layout}
      className="scope-year"
      value={String(year)}
      options={[...years].reverse().map((y) => ({ value: String(y), label: String(y) }))}
      onChange={(v) => onChange(Number(v))}
      testId={testId}
    />
  );
}

export function TerritoryPicker({
  index,
  value,
  onChange,
  layout = 'inset',
  testId = 'territory-picker',
}: {
  index: TerritoryIndex;
  value: Territory;
  onChange: (t: Territory) => void;
  layout?: Layout;
  testId?: string;
}) {
  const currentId = territoryId(value);
  const search = useCallback(
    (q: string): ComboGroup[] =>
      searchTerritories(index, q, 8, currentId).map((g) => ({
        id: g.id,
        label: g.label,
        hideLabel: g.hideLabel,
        more: g.more,
        note: g.note,
        options: g.options.map((o) => ({ id: o.id, label: o.label, detail: o.detail })),
      })),
    [index, currentId],
  );
  return (
    <Combobox
      label="Territory"
      layout={layout}
      className="scope-territory"
      icon="map-pin"
      value={currentId}
      valueLabel={territoryLabel(value, index.stateName)}
      placeholder="National, a region, state or city"
      search={search}
      onSelect={(id) => {
        const o = index.byId.get(id);
        if (o) onChange(o.territory);
      }}
      testId={testId}
    />
  );
}

/** "Trulicity · 2024 · Ohio" */
export function scopeSummary(meta: DataMeta, brand: number, year: number, territory: Territory, index: TerritoryIndex): string {
  const name = meta.products.find((p) => p.id === brand)?.name ?? `Product ${brand}`;
  return `${name} · ${year} · ${territoryLabel(territory, index.stateName)}`;
}

