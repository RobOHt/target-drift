/**
 * Development gallery at #/dev/components: every component with fixture data, for review and screenshots.
 * Not linked from the app. Loaded as its own chunk.
 */
import { type ReactNode, useMemo, useState } from 'react';
import { AppContext } from '../app-context';
import { Button, IconButton } from '../components/Button';
import { Callout } from '../components/Callout';
import { BarChart } from '../components/charts/BarChart';
import { DriftCurve } from '../components/charts/DriftCurve';
import { FactorBars } from '../components/charts/FactorBars';
import { LineChart } from '../components/charts/LineChart';
import { Sparkline } from '../components/charts/Sparkline';
import { StackedBar } from '../components/charts/StackedBar';
import { TierMatrix } from '../components/charts/TierMatrix';
import { Chip, ChipGroup } from '../components/Chip';
import { Combobox } from '../components/Combobox';
import { Drawer } from '../components/Drawer';
import { EmptyState } from '../components/EmptyState';
import { KpiTile } from '../components/KpiTile';
import { Select } from '../components/Select';
import { Skeleton, SkeletonText } from '../components/Skeleton';
import { type Column, Table } from '../components/Table';
import { Tabs } from '../components/Tabs';
import { Tag, TierBadge } from '../components/Tag';
import { Tooltip } from '../components/Tooltip';
import { addApproval, clearApprovals } from '../lib/approvals';
import {
  CAT,
  DIVERGING,
  EMPHASIS_COLOR,
  KIND_COLOR,
  OTHER_COLOR,
  PRODUCT_COLOR,
  PRODUCT_ORDER,
  productColor,
  SEGMENT_KIND,
  TIER_COLOR,
  TIERS,
} from '../lib/colors';
import { SEGMENTS } from '../lib/definitions';
import { compact, int, pct, pts, score as fmtScore, signedInt } from '../lib/format';
import { NATIONAL, type Territory } from '../lib/territory';
import { ApprovalsDrawer } from '../shell/ApprovalsDrawer';
import { DiagnosticsDrawer } from '../shell/DiagnosticsDrawer';
import { Logo } from '../shell/Logo';
import { brandGroups, TerritoryPicker } from '../shell/ScopePickers';
import { DEFAULT_WEIGHTS } from '../../../src/engine/types';
import {
  BREAKDOWN,
  CLASS_NATIONAL,
  DRIFT_POINTS,
  FIXTURE_APP,
  FIXTURE_META,
  FIXTURE_TERRITORIES,
  type FixtureRow,
  makeRows,
  NATIONAL_CLAIMS,
  PRODUCT_CLAIMS,
  PRODUCT_NAMES,
  TIER_MATRIX,
  YEARS,
} from './fixtures';

const SECTIONS = [
  ['foundations', 'Foundations'],
  ['buttons', 'Buttons'],
  ['fields', 'Fields'],
  ['navigation', 'Tabs'],
  ['labels', 'Chips and tags'],
  ['kpi', 'KPI tiles'],
  ['feedback', 'Feedback'],
  ['drawers', 'Drawers'],
  ['table', 'Table'],
  ['charts', 'Charts'],
] as const;

function Section({ id, title, lede, children }: { id: string; title: string; lede?: string; children: ReactNode }) {
  return (
    <section id={`g-${id}`} className="gallery__section" aria-labelledby={`g-${id}-h`}>
      <h2 id={`g-${id}-h`}>{title}</h2>
      {lede ? <p>{lede}</p> : null}
      {children}
    </section>
  );
}

function Swatch({ color, name, note }: { color: string; name: string; note?: string }) {
  return (
    <div className="swatch">
      <span className="swatch__chip" style={{ background: color }} />
      <span className="swatch__text">
        <span>{name}</span>
        <code>{note ?? color}</code>
      </span>
    </div>
  );
}

export default function Gallery() {
  return (
    <AppContext.Provider value={FIXTURE_APP}>
      <GalleryBody />
    </AppContext.Provider>
  );
}

function GalleryBody() {
  const [brand, setBrand] = useState('2');
  const [year, setYear] = useState('2024');
  const [territory, setTerritory] = useState<Territory>(NATIONAL);
  const [tab, setTab] = useState('chart');
  const [selected, setSelected] = useState<string[]>(['switch_out']);
  const [drawer, setDrawer] = useState<null | 'plain' | 'diagnostics' | 'approvals'>(null);
  const [cards, setCards] = useState(false);
  const [lastOpened, setLastOpened] = useState<string>('');
  const rows = useMemo(() => makeRows(200_000), []);
  const smallRows = useMemo(() => makeRows(40, 11), []);

  const columns: Column<FixtureRow>[] = [
    { id: 'rank', header: 'Rank', width: '64px', align: 'right', sortable: true, defaultDir: 'asc', sortValue: (r) => r.rank, render: (r) => int(r.rank), card: 'meta' },
    { id: 'score', header: 'Score', width: '92px', sortable: true, sortValue: (r) => r.score, render: (r) => <TierBadge tier={r.tier} score={fmtScore(r.score)} />, card: 'meta' },
    {
      id: 'hcp',
      header: 'HCP',
      width: 'minmax(200px, 1.4fr)',
      sortable: true,
      defaultDir: 'asc',
      sortValue: (r) => r.pid,
      card: 'title',
      render: (r) => (
        <span className="cell-2">
          <span className="cell-2__main">
            <code>{r.pid}</code> {r.specialty}
          </span>
          <span className="cell-2__sub">
            {r.city}, {r.state}
          </span>
        </span>
      ),
    },
    { id: 'why', header: 'Why see this HCP', width: 'minmax(220px, 1.6fr)', render: (r) => <Tag kind={SEGMENT_KIND[r.segment]}>{r.why}</Tag> },
    { id: 'b1', header: 'Trulicity claims', width: '128px', align: 'right', sortable: true, sortValue: (r) => r.b1, render: (r) => <span>{int(r.b1)} <span className="subtle">{signedInt(r.b1 - r.b0)}</span></span> },
    { id: 's1', header: 'Share', width: '116px', align: 'right', sortable: true, sortValue: (r) => r.s1, render: (r) => <span>{pct(r.s1)} <span className="subtle">{pts(r.ds)}</span></span> },
    { id: 'c1', header: 'GLP-1 claims', width: '104px', align: 'right', sortable: true, sortValue: (r) => r.c1, render: (r) => int(r.c1) },
    { id: 'trend', header: '2019 to 2024', width: '120px', render: (r) => <Sparkline values={r.spark} labels={YEARS} label={`Trulicity claims for ${r.pid}`} accent={PRODUCT_COLOR[2]} />, card: 'field' },
  ];

  const lineSeries = PRODUCT_ORDER.filter((id) => PRODUCT_CLAIMS[id]).map((id) => ({
    id: String(id),
    label: PRODUCT_CLAIMS[id]!.name,
    color: productColor(id, 2),
    values: PRODUCT_CLAIMS[id]!.values,
  }));

  const shareRows = YEARS.map((y, i) => {
    const values: Record<string, number> = {};
    let named = 0;
    for (const id of [0, 2, 1, 4, 3]) {
      const v = NATIONAL_CLAIMS[id]?.[i] ?? 0;
      values[String(id)] = v;
      named += v;
    }
    values.other = Math.max(0, (CLASS_NATIONAL[i] ?? 0) - named);
    return { id: String(y), label: String(y), values };
  });

  return (
    <div className="gallery" data-testid="gallery">
      <header className="page-header">
        <div className="page-header__text">
          <p className="eyebrow">Development</p>
          <h1 className="page-title brandmark">
            <Logo size={28} />
            Component gallery
          </h1>
          <p className="page-lede">
            Every component with fixture data, for review. Numbers here are fixtures, not computed from the dataset.{' '}
            <a href="#/drift">Open the app</a>.
          </p>
        </div>
      </header>
      <nav aria-label="Gallery sections" className="row-wrap">
        {SECTIONS.map(([id, label]) => (
          <a
            key={id}
            className="btn btn--secondary btn--sm"
            href={`#/dev/components`}
            onClick={(e) => {
              e.preventDefault();
              document.getElementById(`g-${id}`)?.scrollIntoView({ block: 'start' });
            }}
          >
            {label}
          </a>
        ))}
      </nav>

      <Section id="foundations" title="Foundations" lede="Tokens live in web/src/styles/tokens.css. Product colors are fixed per product and validated for color vision deficiency.">
        <h3 className="sub-title">Products</h3>
        <div className="gallery__swatches">
          {PRODUCT_ORDER.map((id) => (
            <Swatch key={id} color={PRODUCT_COLOR[id]!} name={PRODUCT_NAMES[id] ?? `Product ${id}`} />
          ))}
          <Swatch color={OTHER_COLOR} name="Other products" />
          <Swatch color={EMPHASIS_COLOR} name="Selected brand without a hue" />
        </div>
        <h3 className="sub-title">Segment kinds</h3>
        <div className="gallery__swatches">
          {Object.entries(KIND_COLOR).map(([k, c]) => (
            <Swatch key={k} color={c} name={k} />
          ))}
        </div>
        <h3 className="sub-title">Tiers, diverging and accent</h3>
        <div className="gallery__swatches">
          {TIERS.map((t) => (
            <Swatch key={t} color={TIER_COLOR[t].fill} name={`Tier ${t}`} />
          ))}
          <Swatch color={DIVERGING.up[2]} name="Moves up" />
          <Swatch color={DIVERGING.down[2]} name="Moves down" />
          <Swatch color={DIVERGING.mid} name="No change" />
          <Swatch color="#1f63c6" name="Accent (UI only)" />
          <Swatch color={CAT.blue} name="Categorical blue" />
        </div>
        <h3 className="sub-title">Type</h3>
        <div className="stack-sm">
          <p style={{ fontSize: 'var(--fs-hero)', fontWeight: 600, lineHeight: 1.1 }}>58%</p>
          <p style={{ fontSize: 'var(--fs-3xl)', fontWeight: 600 }}>KPI value 1,240</p>
          <p style={{ fontSize: 'var(--fs-2xl)', fontWeight: 600 }}>Page title</p>
          <p style={{ fontSize: 'var(--fs-xl)', fontWeight: 600 }}>Section title</p>
          <p style={{ fontSize: 'var(--fs-lg)' }}>Lead text, 16 px</p>
          <p>Body text, 14 px. Plain and specific, with numbers like 1,439,897 that line up in tables.</p>
          <p className="small muted">Secondary text, 13 px</p>
          <p className="xsmall subtle">Caption, 12 px</p>
        </div>
      </Section>

      <Section id="buttons" title="Buttons">
        <div className="gallery__row">
          <Button variant="primary">Send for approval</Button>
          <Button variant="secondary">Export CSV</Button>
          <Button variant="ghost" icon="activity">
            Diagnostics
          </Button>
          <Button variant="ghost" icon="approvals" badge={3} badgeLabel="pending">
            Approvals
          </Button>
          <Button variant="danger">Reject</Button>
          <Button variant="primary" disabled>
            Disabled
          </Button>
          <Button variant="secondary" size="sm" icon="refresh">
            Small
          </Button>
          <IconButton icon="close" label="Close" />
          <IconButton icon="menu" label="Open menu" variant="secondary" />
        </div>
      </Section>

      <Section id="fields" title="Fields" lede="Native selects for brand and year; a searchable combobox for territory (try the arrow keys, Enter and Escape).">
        <div className="gallery__row" style={{ alignItems: 'flex-end' }}>
          <div style={{ width: 220 }}>
            <Select label="Brand" value={brand} onChange={setBrand} groups={brandGroups(FIXTURE_META, Number(year))} />
          </div>
          <div style={{ width: 120 }}>
            <Select label="Year" value={year} onChange={setYear} options={[2024, 2023, 2022, 2021, 2020].map((y) => ({ value: String(y), label: String(y) }))} />
          </div>
          <div style={{ width: 300 }}>
            <TerritoryPicker index={FIXTURE_TERRITORIES} value={territory} onChange={setTerritory} layout="stacked" />
          </div>
          <div style={{ width: 240 }}>
            <Select label="Small select with hint" size="sm" value="all" hint="Filters the call plan" onChange={() => undefined} options={[{ value: 'all', label: 'All specialties' }]} />
          </div>
        </div>
        <h3 className="sub-title">Top bar fields (label inside)</h3>
        <div className="gallery__row" style={{ padding: 12, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8 }}>
          <div style={{ width: 210 }}>
            <Select label="Brand" layout="inset" value={brand} onChange={setBrand} groups={brandGroups(FIXTURE_META, Number(year))} />
          </div>
          <div style={{ width: 118 }}>
            <Select label="Year" layout="inset" value={year} onChange={setYear} options={[2024, 2023, 2022, 2021, 2020].map((y) => ({ value: String(y), label: String(y) }))} />
          </div>
          <div style={{ width: 280 }}>
            <TerritoryPicker index={FIXTURE_TERRITORIES} value={territory} onChange={setTerritory} />
          </div>
        </div>
        <p className="small muted" style={{ marginTop: 8 }}>
          Territory search covers regions, states and cities; with no text it lists the largest cities first.
        </p>
        <div style={{ width: 320, marginTop: 16 }}>
          <Combobox
            label="Generic combobox"
            value="b"
            valueLabel="Beta"
            search={(q) => [
              {
                id: 'all',
                label: 'Letters',
                options: [
                  { id: 'a', label: 'Alpha' },
                  { id: 'b', label: 'Beta' },
                  { id: 'g', label: 'Gamma', detail: 'with a detail line' },
                ].filter((o) => o.label.toLowerCase().includes(q.toLowerCase())),
              },
            ]}
            onSelect={() => undefined}
          />
        </div>
      </Section>

      <Section id="navigation" title="Tabs" lede="In-page tabs with roving focus. Left and Right move, Home and End jump.">
        <Tabs
          label="HCP detail"
          value={tab}
          onChange={setTab}
          items={[
            { id: 'chart', label: 'Score' },
            { id: 'history', label: 'History' },
            { id: 'reasons', label: 'Reasons', count: 3 },
            { id: 'disabled', label: 'Disabled', disabled: true },
          ]}
        >
          <p className="muted">Panel for “{tab}”.</p>
        </Tabs>
      </Section>

      <Section id="labels" title="Chips and tags">
        <ChipGroup label="Segments">
          {SEGMENTS.filter((s) => s.key !== 'non_writer').map((s, i) => (
            <Chip
              key={s.key}
              label={s.label}
              kind={s.kind}
              count={[1240, 3210, 6120, 940, 2210, 4180, 18230, 2700][i]}
              selected={selected.includes(s.key)}
              onToggle={(on) => setSelected((cur) => (on ? [...cur, s.key] : cur.filter((k) => k !== s.key)))}
            />
          ))}
        </ChipGroup>
        <div className="gallery__row" style={{ marginTop: 16 }}>
          {SEGMENTS.map((s) => (
            <Tag key={s.key} kind={s.kind}>
              {s.label}
            </Tag>
          ))}
        </div>
        <div className="gallery__row" style={{ marginTop: 12 }}>
          <Tag tone="neutral">Neutral</Tag>
          <Tag tone="info">Trulicity</Tag>
          <Tag tone="success">Approved</Tag>
          <Tag tone="warning">Pending</Tag>
          <Tag tone="danger">Failed</Tag>
          {TIERS.map((t) => (
            <TierBadge key={t} tier={t} score={fmtScore({ A: 8.4, B: 6.1, C: 4.2, D: 1.3 }[t])} />
          ))}
        </div>
      </Section>

      <Section id="kpi" title="KPI tiles">
        <div className="grid-kpi">
          <KpiTile
            label="Still on the 2022 list"
            value="56%"
            unit="of 33,650 HCPs"
            delta={{ text: '-15 pts', direction: 'down', good: false, versus: 'vs a 1 year old list' }}
            note="14,800 fell out, 3,900 lapsed"
          />
          <KpiTile label="Volume captured" value="38%" delta={{ text: '-12 pts', direction: 'down', good: false, versus: 'vs a fresh list' }} />
          <KpiTile label="Tier A HCPs the list misses" value="1,240" note="Score 7.5 or more in 2024" />
          <KpiTile
            label="Switching out"
            value="3,210"
            delta={{ text: '+18%', direction: 'up', good: false, versus: 'vs 2023' }}
            spark={{ values: [820, 940, 1210, 1880, 2710, 3210], labels: YEARS, label: 'Switching out HCPs' }}
          />
          <KpiTile label="Loading" value="" loading />
        </div>
      </Section>

      <Section id="feedback" title="Feedback">
        <div className="stack">
          <Callout tone="info" title="Annual data">
            The latest year is 2024. A question about this quarter is answered with the latest year.
          </Callout>
          <Callout tone="warning" title="Small brand">
            The prescriber file holds 4% of national Zepbound claims, so its call plan is thin.
          </Callout>
          <Callout tone="danger" title="Could not load the data" action={<Button size="sm">Try again</Button>}>
            fact.parquet answered HTTP 404.
          </Callout>
          <Callout tone="neutral">A neutral note without a title.</Callout>
          <div className="grid-2">
            <div className="card">
              <EmptyState icon="search" title="No HCPs match these filters" action={<Button size="sm">Clear filters</Button>}>
                Try another segment or a larger territory.
              </EmptyState>
            </div>
            <div className="card stack">
              <Skeleton width="40%" height={18} />
              <SkeletonText lines={3} />
              <div className="row">
                <Skeleton width={80} height={28} radius={14} />
                <Skeleton width={110} height={28} radius={14} />
              </div>
            </div>
          </div>
          <div className="row">
            <Tooltip content="Opportunity score from 0 to 10. Hover, or focus with the keyboard, to see this.">
              <Button size="sm" variant="secondary" icon="info">
                Tooltip on hover and focus
              </Button>
            </Tooltip>
          </div>
        </div>
      </Section>

      <Section id="drawers" title="Drawers" lede="Modal side panels: focus moves in, Tab stays inside, Escape closes, and focus returns to the button.">
        <div className="gallery__row">
          <Button onClick={() => setDrawer('plain')}>Open a drawer</Button>
          <Button onClick={() => setDrawer('diagnostics')} icon="activity">
            Diagnostics (fixture log)
          </Button>
          <Button onClick={() => setDrawer('approvals')} icon="approvals">
            Approvals
          </Button>
          <Button
            variant="ghost"
            onClick={() =>
              addApproval({
                brand: 2,
                year: 2024,
                scope: { brand: 2, year: 2024, state: 'OH' },
                from: DEFAULT_WEIGHTS,
                to: { ...DEFAULT_WEIGHTS, classGrowth: 20, brandVolume: 13 },
                summary: 'Weight GLP-1 growth more: 1,240 HCPs move up a tier, 310 move down',
              })
            }
          >
            Add a sample approval request
          </Button>
          <Button variant="ghost" onClick={clearApprovals}>
            Clear approvals
          </Button>
        </div>
        <p className="small muted" style={{ marginTop: 8 }}>
          Approval requests are stored in this browser and also appear in the app.
        </p>
        <Drawer
          open={drawer === 'plain'}
          onClose={() => setDrawer(null)}
          title="HCP 7F3A2C"
          subtitle="Endocrinology · Columbus, OH"
          footer={
            <>
              <Button variant="secondary" onClick={() => setDrawer(null)}>
                Close
              </Button>
              <Button variant="primary">Add to plan</Button>
            </>
          }
        >
          <FactorBars {...BREAKDOWN} note="Ranked 3rd in Ohio with score 6.9: switch out risk adds 1.5." />
        </Drawer>
        <DiagnosticsDrawer open={drawer === 'diagnostics'} onClose={() => setDrawer(null)} />
        <ApprovalsDrawer open={drawer === 'approvals'} onClose={() => setDrawer(null)} />
      </Section>

      <Section
        id="table"
        title="Table"
        lede="200,000 fixture rows, virtualized. Tab into the grid, then use the arrow keys, Page Up and Down, Home and End, and Enter. Headers sort."
      >
        <div className="row" style={{ marginBottom: 12 }}>
          <Button size="sm" variant="secondary" aria-pressed={cards} onClick={() => setCards((v) => !v)}>
            {cards ? 'Show as table' : 'Show as cards'}
          </Button>
          <span className="small muted" aria-live="polite">
            {lastOpened ? `Opened ${lastOpened}` : 'Press Enter on a row to open it'}
          </span>
        </div>
        <Table
          label="Call plan (fixture)"
          columns={columns}
          rows={rows}
          getRowKey={(r, i) => r?.id ?? i}
          rowHeight={52}
          height={460}
          defaultSort={{ id: 'rank', dir: 'asc' }}
          onRowActivate={(r) => setLastOpened(`${r.pid}, rank ${int(r.rank)}`)}
          selectedKey={null}
          minWidth={1000}
          cards={cards ? 'always' : 'auto'}
          testId="gallery-table"
        />
        <div className="grid-2" style={{ marginTop: 16 }}>
          <Table label="Loading table" columns={columns.slice(0, 4)} rows={[]} getRowKey={(_, i) => i} loading height={260} cards="never" />
          <Table
            label="Empty table"
            columns={columns.slice(0, 4)}
            rows={[]}
            getRowKey={(_, i) => i}
            height={260}
            empty={<EmptyState compact icon="search" title="No HCPs match">Try a larger territory.</EmptyState>}
          />
        </div>
        <div style={{ marginTop: 16 }}>
          <Table label="Small table with lazy rows" columns={columns} rows={[...smallRows.slice(0, 12), ...Array<FixtureRow | undefined>(8).fill(undefined)]} rowCount={20} getRowKey={(r, i) => r?.id ?? `s${i}`} height={300} minWidth={1000} />
        </div>
      </Section>

      <Section id="charts" title="Charts" lede="Plain SVG. Every chart has a table view, a text summary, hover and keyboard readouts.">
        <div className="grid-2">
          <LineChart
            title="GLP-1 claims by product"
            subtitle="Medicare Part D prescriber file, claims per year"
            summary="Ozempic overtook Trulicity in 2023; Trulicity fell in 2024 while Mounjaro grew to 4.7M claims."
            x={YEARS}
            series={lineSeries}
            format={compact}
            highlightIndex={5}
          />
          <DriftCurve points={DRIFT_POINTS} year={2024} color={PRODUCT_COLOR[2]} subtitle="Trulicity, deciles 6 to 10, fixture" />
          <BarChart
            title="Where the lost Trulicity claims went"
            subtitle="Claim change at HCPs whose Trulicity claims fell, 2022 to 2024"
            summary="Mounjaro gained most at these HCPs, then Ozempic; Victoza fell too."
            data={[
              { id: '1', label: 'Mounjaro', value: 182340, color: productColor(1, 2), note: '6,120 HCPs' },
              { id: '0', label: 'Ozempic', value: 121990, color: productColor(0, 2), note: '4,880 HCPs' },
              { id: '3', label: 'Rybelsus', value: 8410, color: productColor(3, 2), note: '610 HCPs' },
              { id: '4', label: 'Victoza', value: -12300, color: productColor(4, 2), note: '1,020 HCPs' },
            ]}
            format={signedInt}
            labelHeader="Product"
            valueHeader="Claim change"
            noteHeader="HCPs"
          />
          <BarChart
            title="New writers by specialty"
            summary="Family practice and nurse practitioners account for most new writers."
            data={[
              { id: 'fp', label: 'Family Practice', value: 4210 },
              { id: 'np', label: 'Nurse Practitioner', value: 3990 },
              { id: 'im', label: 'Internal Medicine', value: 3050 },
              { id: 'pa', label: 'Physician Assistant', value: 1380 },
              { id: 'en', label: 'Endocrinology', value: 410 },
              { id: 'ot', label: 'Other', value: 380 },
            ]}
            labelHeader="Specialty"
            valueHeader="New writers"
          />
          <StackedBar
            title="What happened to the 2022 list"
            summary="Of 33,650 HCPs on the 2022 list, 56% still qualify in 2024, 32% fell out and 12% lapsed."
            keys={[
              { key: 'kept', label: 'Still on the list', color: '#2370cd' },
              { key: 'fell', label: 'Fell out', color: '#84b9f3' },
              { key: 'lapsed', label: 'Lapsed', color: OTHER_COLOR },
            ]}
            rows={[{ id: 'list', label: '2022 list', values: { kept: 18844, fell: 10768, lapsed: 4038 } }]}
            rowHeader="List"
          />
          <StackedBar
            title="Share of national GLP-1 claims"
            summary="Trulicity led until 2022; by 2024 Ozempic holds about half of national claims."
            keys={[
              ...[0, 2, 1, 4, 3].map((id) => ({ key: String(id), label: PRODUCT_CLAIMS[id]!.name, color: productColor(id, 2) })),
              { key: 'other', label: 'Other', color: OTHER_COLOR },
            ]}
            rows={shareRows}
            format={compact}
            rowHeader="Year"
          />
          <div className="card">
            <FactorBars {...BREAKDOWN} subtitle="HCP 7F3A2C, Trulicity 2024" note="Ranked 3rd in Ohio with score 6.9: switch out risk adds 1.5." />
          </div>
          <div className="card">
            <TierMatrix matrix={TIER_MATRIX} subtitle="GLP-1 growth weight 8% to 20%, fixture" />
          </div>
        </div>
        <h3 className="sub-title">Sparklines</h3>
        <div className="gallery__row">
          <Sparkline values={[120, 180, 260, 410, 380, 300]} labels={YEARS} label="Trulicity claims" accent={PRODUCT_COLOR[2]} />
          <Sparkline values={[0, 0, 0, 40, 220, 610]} labels={YEARS} label="Mounjaro claims" accent={PRODUCT_COLOR[1]} />
          <Sparkline values={[50, 50, 50, 50, 50, 50]} labels={YEARS} label="Flat" highlight={4} />
          <Sparkline values={[0, 0, 0, 0, 0, 0]} labels={YEARS} label="None" />
        </div>
      </Section>
      <p className="small subtle" style={{ marginTop: 48 }}>
        Independent demo by Robin Zhong. Not affiliated with ODAIA or CMS.
      </p>
    </div>
  );
}
