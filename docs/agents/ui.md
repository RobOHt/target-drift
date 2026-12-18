# UI: agent notes

Owner: the UI agent. Scope: `web/src/**`, `web/index.html`, `web/public/**` (not `web/public/data/**`), this file.

## Status (phase 1)

| # | Item | State |
|---|---|---|
| 1 | Design tokens and base styles (`web/src/styles/*.css`) | done |
| 2 | Boot (`web/src/lib/boot.ts`), engine creation (`web/src/lib/engine.ts`), loading and error screens | done |
| 3 | Store (context + reducer) mirrored in the URL hash (`web/src/state/*`) | done |
| 4 | Components (Button, Select, Combobox, Tabs, Drawer, Chip, Tag, KPI, Tooltip, Skeleton, EmptyState, Callout, Table) | done |
| 5 | Charts (Sparkline, LineChart, BarChart, StackedBar, FactorBars, TierMatrix, DriftCurve) | done |
| 6 | Shell: top bar, pickers, nav, mobile menu | done |
| 7 | Flags, Diagnostics drawer, Approvals drawer | done |
| 8 | Data & method page | done |
| 9 | Gallery `#/dev/components` | done |
| 10 | Browser check at 1440, 1024, 768, 390 (vite preview + Playwright) | done, see Verified |

## Map

- `web/src/main.tsx` reads flags, starts the boot before the first render, mounts `App`.
- `web/src/App.tsx`: `#/dev/components` renders the gallery (lazy chunk, fixture data, no boot); anything else
  shows `LoadingScreen` / `ErrorScreen` from the shared `BootRun`, then `Shell`.
- `web/src/lib/boot.ts`: engine download (DuckDB-WASM) in parallel with `meta.json` then the three Parquet files
  (streamed, `?v=<meta.version>`, size and SHA-256 checked against meta), `loadTables`, then `createEngine`.
  Timings in `BootResult.timings` (Data & method shows them). The city list for the territory picker
  (`loadPlaces` in `web/src/lib/territory.ts`, about 150 to 300 ms) runs after app-ready, off the critical path;
  a deep-linked city is accepted provisionally and re-checked when the list arrives (unknown city falls back to
  its state).
- `web/src/lib/engine.ts`: `createEngine(db, meta, { loadFile })`; `loadFile` fetches `npi_hash.parquet` on demand.
- `web/src/app-context.tsx`: `useApp()` gives `{ db, meta, engine, timings, places, territories }`.
- `web/src/state/store.tsx`: `useStore()` gives `state { view, scope, params }`, `navigate`, `setBrand`, `setYear`,
  `setTerritory`, `setSpecialty`, `setParams(params, 'push' | 'replace')`, `hrefFor(view, params)`.
  Links: `#/<view>?brand=2&year=2024[&region=|&state=OH[&city=Columbus]][&spec=]&<view params>`.
  Invalid values are fixed and the link is replaced (not pushed). Views: `drift`, `call-plan`, `what-if`, `ask`, `data`.
- `web/src/flags.ts`: `useFlags()`, `setFlag`, `?ff=ask:off,upload:on` in the page query or the hash query.
- `web/src/lib/approvals.ts`: `addApproval`, `decideApproval`, `useApprovals`, `useActiveWeights` (localStorage).
- `web/src/lib/colors.ts`: `productColor(id, brand)`, `PRODUCT_ORDER`, kind and tier colors.
- `web/src/lib/definitions.ts`: segment rules in plain words, factor text; numbers come from `src/engine/model.ts`.
- `web/src/lib/format.ts`: UI formatting (bytes, ms, compact, pct, pts). Reason text uses `src/engine/format.ts`.

## Test hooks

- `data-testid="app-ready"` on the shell root once boot finished (also `data-view`).
- Boot: `boot-loading`, `boot-step-<engine|data|tables|analytics>`, `boot-error`, `boot-retry`.
- Top bar: `brand-picker` (select), `year-picker` (select), `territory-picker` (combobox input),
  `nav-<view>` links (with `aria-current="page"`), `open-diagnostics`, `open-approvals`, `open-menu` (under 640 px).
- Drawers: `diagnostics`, `approvals`, `menu`; flags `flag-<key>` (role switch); `approval`, `approvals-empty`.
  The menu (under 640 px) has its own copies of the pickers: `menu-brand-picker`, `menu-year-picker`,
  `menu-territory-picker`.
- Views: `view-<id>`, `view-data`, `view-not-found`, `view-off`; Data & method: `caveats`, `coverage-table`,
  `product-table`, `segments-table`, `factors-table`, `boosts-table`, `perf-timings`, `perf-steps`, `perf-queries`,
  `build-info`, `disclaimer`. Gallery: `gallery`, `gallery-table`.

## Decisions

- Product colors are fixed per product id (`web/src/lib/colors.ts`), from the dataviz reference palette, chosen by
  running its validator (2026-12-17). The five biggest products by 2019 to 2024 claims (Ozempic aqua, Trulicity
  blue, Mounjaro red, Victoza yellow, Rybelsus green) use a hue set that passes on all pairs, so any mix of them
  stays distinguishable; the full eight in `PRODUCT_ORDER` pass on adjacent pairs (worst CVD dE 15.4). Smaller
  products share the "Other" gray; a selected brand without its own hue is drawn in charcoal.
- Four of those hues are under 3:1 on white, so every chart ships a table view, direct labels and a text summary.
- Single series bars use slate `#4f6382`, not a product hue, so a neutral chart never suggests a product.
- Light theme only (dark text on light, per the brief).
- Top level views are links with `aria-current="page"` (each view has a URL), not ARIA tabs. `Tabs` is for
  in-page tabs.
- Default brand is Trulicity (id 2): the clearest drift story (losing share to Mounjaro and Ozempic). One constant:
  `PREFERRED_DEFAULT_BRAND` in `web/src/state/store.tsx`.
- Table: ARIA grid with row focus (roving tabindex); the focused row is always kept rendered by the virtualizer's
  range extractor, so focus is never lost while scrolling. Under 640 px rows render as cards.
- Drawer: native `<dialog>` with `showModal()` (background inert) plus a Tab wrap and focus return.
- Boot runs once per page (module singleton), so React StrictMode and leaving to the gallery do not reload data.
- The missing-value placeholder is `n/a` (the copy style allows no dashes).

## Verified (2026-12-18, vite preview on 4191, Playwright Chromium)

- Boot with a throttled network: each step shows bytes and percent; app-ready about 2.5 s warm, 10 s at 6 MB/s cold.
- Error screen (fact.parquet forced to 503): message names the step, focus on the title, Try again recovers.
- Keyboard only: Tab order skip link, home, brand, year, territory; arrows change the selects; the combobox filters,
  announces counts, Enter selects, Escape restores; back and forward restore the scope.
- Links: valid city kept; unknown city falls back to its state; bad brand or year fixed; unknown view shows Not found.
- Drawers: focus moves in, Tab stays inside, Escape closes, focus returns. Flags toggle, persist, hide the view.
  Approve sets the active weights.
- Table: 200,000 rows, 20 in the DOM; arrows, PageDown, End, Home, Enter; focus survives a long wheel scroll;
  sort sets aria-sort. Cards under 640 px with the same keys.
- No horizontal page overflow at 1440, 1024, 768, 390.

## Next (phase 2 needs)

- Drift, Call plan, What if and Ask views replace `PlaceholderView` in `web/src/shell/Shell.tsx`.
- Components already take the engine's shapes: `FactorBars` takes `ScoreBreakdown` (score, tier, groups),
  `DriftCurve` takes `DriftCurvePoint[]`, `TierMatrix` takes `ScenarioResult.matrix`, `Table` pages through
  `callPlan({ offset, limit })` with `rowCount`, sparse `rows` and `onRangeChange`, and server sort through
  `sort` plus `onSortChange` (map column ids to `CallPlanQuery.sort`).
- Advisor: `AnswerVisual.data` should give chart props without colors, with product ids, so the UI colors them
  (`productColor(id, brand)`): line `{ x, series: [{ id, label, productId?, values }] }`, bar
  `{ data: [{ id, label, value, productId?, note? }] }`, stacked `{ keys: [{ key, label, productId? }], rows }`,
  matrix `number[][]`, factors `ScoreBreakdown`, table `{ columns, rows }`. Suggested questions by persona
  (Brand, Sales, Analytics, Ops) from the catalog.
- What if calls `addApproval({ brand, year, scope, from, to, summary })` from `web/src/lib/approvals.ts`; views
  read weights with `useActiveWeights()`.
- Warm the feature table for the current scope after app-ready (`engine.ensureFeatures(brand, year)`), off the
  critical path; show the view skeleton while it builds.
- Data & method: add the Ask eval summary (from `docs/evals/`) and the backtest table (flag `backtest`).
- The release date of the latest CMS file is a UI constant (`LATEST_RELEASE` in `definitions.ts`); it belongs in
  `meta.json` (pipeline).
- `npm run typecheck` passes at the end of phase 1 (a short-lived error in `src/advisor/narrative.ts` came and
  went with the advisor's work in progress).
