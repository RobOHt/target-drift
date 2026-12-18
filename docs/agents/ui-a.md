# UI phase 2, agent A: Drift, Call plan, HCP panel

Owner: UI agent A. Scope: `web/src/views/Drift.tsx`, `web/src/views/drift/**`, `web/src/views/CallPlan.tsx`,
`web/src/views/callplan/**`, `web/src/views/hcp/**`, `web/src/styles/views/{drift,callplan,hcp}.css`,
`e2e/drift.spec.ts`, `e2e/call-plan.spec.ts`, this file. What if, Ask and Data & method belong to agent B.

## Status

| # | Item | State |
|---|---|---|
| 1 | HCP panel (`views/hcp/`) | done |
| 2 | Call plan (`views/CallPlan.tsx`, `views/callplan/`) | done |
| 3 | Drift (`views/Drift.tsx`, `views/drift/`) | done |
| 4 | e2e (`e2e/call-plan.spec.ts` 5 tests, `e2e/drift.spec.ts` 6 tests) | done, 11 of 11 pass |
| 5 | Browser check at 1440 and 390 px (T3 browser, production build), screenshots in `docs/uat/drafts/` | done |

`npx tsc --noEmit -p tsconfig.json` passes (2026-12-18).

## Map

- `views/hcp/useHcpParam.ts`: `hcp=<id>` in the link opens the panel. `open(id)` pushes a history entry and
  remembers the link it came from; `close()` goes back to that entry when it is still the one behind (so Back
  after closing does not reopen the panel), otherwise it pushes the link without `hcp`. A malformed `hcp` is
  dropped with `replace`. `href(id)` builds a shareable link; story rows are real links (`opensInPlace` lets
  a modified click open a new tab).
- `views/hcp/HcpPanel.tsx`: phase 1 Drawer, `testId="hcp-panel"`, 620 px (full width on phones). Loads
  `engine.hcpDetail(scope, id, weights)` (`useHcpDetail`, stale answers dropped). Focus goes to the panel's
  summary block (`hcp-header`, tabindex -1: WAI-ARIA advice for dialogs with long content); Escape or close
  returns focus to the opener (row, card or story link); a panel that came with the page gives focus to the
  page title on close. Header: segment tag with "Observed 2023 to 2024, not a prediction", score with tier,
  rank, B claims and share with signed changes, the engine's rank note. Then the reason card, FactorBars,
  B and its top competitors by year (product colors), GLP-1 claims by year (slate), sources with the
  reporting floor and the dataset link, the load time, and Copy link in the footer (Clipboard API, then a
  textarea fallback placed inside the open dialog because the page behind a modal is inert).
- `views/hcp/bits.tsx`: `Delta` (signed change with a direction class and a sign, never color alone),
  `claimsText` ("under 11" for an unreported cell), `placeText`, `NoEngine`.
- `views/CallPlan.tsx`: `useWarmFeatures` runs `engine.ensureFeatures(brand, year)` on mount and on brand or
  year change (skeleton table meanwhile, time shown). `callplan/usePlanPages.ts` pages `engine.callPlan` 100
  rows at a time: one request in flight, after each answer it asks for the pages on screen now (a fast scroll
  or End asks only for where it lands), keeps at most 40 pages, and keeps the old rows on screen dimmed while
  a new query's first page loads (no skeleton flash). The table remounts when the shown query changes, so it
  starts at the top. Rows use index keys, so a row that loads never steals focus.
- `callplan/columns.tsx`: Rank, Score (tier badge), HCP, Why, B claims, Share, GLP-1 claims, 2019 to 2024
  sparkline (hidden from 640 to 1099 px so the grid fits a tablet). Header sorts map to the engine's one
  direction per sort (`SORT_BY_COLUMN`); the sort select and the headers write the same `sort` param.
- `callplan/WhyPeek.tsx`: the full reason in a floating card (portal, fixed position, never clipped by the
  table's scroll box) on hover over a clamped why cell or on keyboard focus of its row; stays while hovered,
  Escape closes (WCAG 1.4.13); aria-hidden because the cell holds the full text already (the clamp is visual).
- `callplan/RankExplainer.tsx`: "Rank is not the score", the boosts from `RANK_BOOSTS` (engine model), and
  `MethodLink`, which opens Data & method and moves to `#dm-definitions` (agent B's page: if that id
  changes, the link still opens the page).
- `views/Drift.tsx`: header with the engine headline first (large, aria-live), then the controls
  (`drift/DriftControls.tsx`), KPI tiles, the list breakdown, where the lost volume went, the drift curve
  and two story lists (`drift/DriftSections.tsx`). `drift/useDriftReport.ts` loads `drift` and
  `driftCurve` under separate keys (the curve depends only on scope and cut, so a base year change reruns
  only the report), starts the curve after the report (one query at a time in DuckDB-WASM, so the headline
  comes about 0.7 s sooner on a first load), and keeps the previous answer on screen, dimmed, meanwhile.
- `drift/listParams.ts`: `base` (default two years back, or the nearest earlier year with writers), `cut`
  (default 6; links may carry 1 to 10, the select offers 5 to 10 plus the linked value), cut labels in the
  engine's words (`decileText`), so labels and headline say "deciles 9 to 10" alike.
- `drift/UploadPanel.tsx` (flag `upload`): paste or file, every 10 digit number read as an NPI,
  `engine.matchNpis`, counts of matched, not found and invalid (repeats removed and counted), then
  `saveUploadedList` and `list=upload`. The sample button runs one read only query through `engine.sql`
  (scope conditions from `attributeConditions`, so territory text goes through `lit()`): 500 random HCPs
  with GLP-1 claims in Y or Y - 1 in the territory, no NPI involved.

## Test hooks

- Views: `view-call-plan`, `view-drift`; no engine: `call-plan-no-engine`, `drift-no-engine`.
- Call plan: `call-plan-filters`, `segment-chip-<segment>`, `segment-clear`, `specialty-filter`, `sort-select`,
  `rank-explainer`, `call-plan-total` (status line), `call-plan-table` (grid rows and cards carry
  `data-row-index`; cards under 640 px are `.dcard`), `why-peek`.
- HCP panel: `hcp-panel` (dialog), `hcp-header` (`data-state` loading, ready or error), `hcp-rank-note`,
  `hcp-reason`, `hcp-breakdown` (FactorBars), `hcp-history`, `hcp-class`, `hcp-sources`, `hcp-copy-link`.
- Drift: `drift-headline`, `drift-controls`, `drift-mode-deciles`, `drift-mode-upload` (radios),
  `drift-base-year`, `drift-cut` (selects), `drift-kpis` with `kpi-list-size`, `kpi-kept`, `kpi-fell-out`,
  `kpi-lapsed`, `kpi-capture`, `kpi-missing`; `drift-stack`, `drift-went`, `drift-curve`, `stories-lost`,
  `stories-missing` (rows `story`), `drift-empty`, `drift-empty-action`; upload: `upload-panel`,
  `upload-textarea`, `upload-match`, `upload-file`, `upload-random`, `upload-result`, `upload-current`.

## Decisions

- Local filters (segment chips, sort, base year, cut, list mode) replace the link (no history entry per
  click); opening an HCP pushes one, so Back closes the panel. The top bar's scope pickers still push.
- Defaults are not written into the link: `#/drift?brand=2&year=2024` means base two years back and cut 6,
  so changing the year moves the default base with it. Invalid values are removed with `replace`.
- `segments: []` means "no segment" to the engine (like `hcpIds: []`), so the call plan passes `undefined`
  for "all segments" (which also keeps the fast top-N path for the default view).
- Call plan title: "Trulicity call plan, Ohio, 2024" ("nationwide" for National). Lede and empty states use
  the engine's `scopeLabel` wording. The status line's count is the live region; the timing is not.
- B claims of 0 show as "under 11" (CMS suppresses cells under the reporting floor; 0 is not known).
- List status colors (kept, fell out, lapsed) are the blue ordinal ramp `TIER_COLOR` A, B, C. The phase 1
  gallery fixture used #2370cd, #84b9f3 and gray, which fails the validator as an ordinal set (fell out and
  lapsed 0.044 apart in lightness); A, B, C pass all ordinal checks (dataviz script, 2026-12-18).
- Where the lost volume went: the brand's own loss first (its color), then up to 6 competitors by size of
  change, the rest folded into "N other products" (gray), values signed and compact, summary sentence shown.
- An empty base year list (Mounjaro before 2022) shows the engine's sentence as the headline and a card with
  one action: the nearest year that has a list (nationally from meta.json at once; in a territory from the
  drift curve, and no action until it loads, so the button never changes under the pointer), else a later
  analysis year, else "pick another brand" (Saxenda has no writers in any year).
- An uploaded list with no match keeps the previous list and says so; the list's label shows while it
  drives the report. The engine's headline calls the random sample "uploaded HCPs"; the panel names it.
- Copy: no dashes as separators; every figure on screen comes from the engine, meta.json or a model
  constant (`REPORTING_FLOOR`, `RANK_BOOSTS`); no NPI-like example text anywhere.

## Shared files changed

None. The views import their own CSS (`web/src/styles/views/*.css`), so `main.tsx` is untouched. The views
import pure helpers from the engine (`scopeLabel` and `decileText` from `src/engine/narrate.ts`,
`attributeConditions` and `int` from `src/engine/sql.ts`) for wording and the one sample query.

## Engine issues found

No bugs. Notes for the engine agent:

- `drift()` awaits the feature build before its own queries although only `missingTierA` needs features; a
  first drift on a cold brand and year therefore costs the build (1.7 s here) plus 0.6 s. Splitting it would
  not shorten the single call, but a `missingTierA` computed lazily (or a separate call) would let the UI
  show the headline before the build.
- The drift story texts compare the base year with Y, while the HCP panel's reason compares Y - 1 with Y, so
  the same HCP can read "Ozempic rose by 2,065" (2022 to 2024) in a story and "Switching to Mounjaro" (2023
  to 2024) in the panel. Both are right; the panel labels its period ("Observed 2023 to 2024").

## e2e

Run with a private output folder when another agent may run Playwright at the same time (both write
`test-results/`; a concurrent run deletes the other's trace files and fails it at context close):

```
npx vite build --config web/vite.config.ts --outDir ../dist-a
npx vite preview --config web/vite.config.ts --outDir ../dist-a --port 4192 --strictPort --bypass-lock
E2E_PORT=4192 E2E_REUSE_SERVER=1 npx playwright test e2e/drift.spec.ts e2e/call-plan.spec.ts --output=<private dir>
```

- `call-plan.spec.ts`: rows with rank, score, reason, sparkline; ranks in order; no NaN or unfilled slots; a
  segment chip sets `seg=` and keeps plan ranks, survives a reload, "Show all segments" clears it;
  ArrowDown then Enter opens the panel on row 2 (rank note "Ranked 2nd in Ohio"), focus on its summary, six
  factor rows, Escape closes, `hcp` leaves the link, focus is back on row 2; a Texas Mounjaro new writer
  link, then the copied link with `hcp` on a fresh load opens the same HCP; 390 px shows cards, no page
  overflow, a card opens a full width panel.
- `drift.spec.ts`: the headline with the engine's checked facts (15,708 HCPs, 9,905 kept, 63%), tiles that
  add up and agree with it; base 2023 gives 18,682 and 13,259 and `base=2023`; cut 9 gives "deciles 9 to
  10" and `cut=9`, cut 6 drops it; the curve table has six base years; where it went names Mounjaro; five
  stories each; a story opens the panel and Back closes it with focus back on the story; the random sample
  list (500 HCPs) survives a reload, a paste with no valid NPI keeps it; Mounjaro base 2021 shows the empty
  card and "Use the 2022 list" fixes it.

## Measured in the browser (production build on 4192, T3 browser, this laptop, 2026-12-18)

| Step | Time |
|---|---|
| App ready after navigation (data in the HTTP cache) | 4.9 s |
| Feature build, Trulicity 2024 (query log) | 1.7 s |
| First drift report, including that build | 2.5 to 2.8 s |
| Drift curve (after the report) | 0.75 s |
| Drift, base year changed | 0.72 s (0.79 s to screen) |
| Drift, cut changed (report, then curve) | 1.4 s |
| Drift, Ohio | 0.4 s |
| Call plan first page, Ohio | 143 to 198 ms |
| Call plan first page, national (125,706 HCPs) | 220 ms (294 ms to screen) |
| Call plan, End key to row 5,950 of Ohio | about 300 ms |
| HCP panel (hcpDetail) | 119 to 165 ms |
| Random sample list of 500 | 129 ms |
| NPI match of 43 numbers, first use (loads npi_hash.parquet) | 223 ms (dev server) |
| Feature build, Mounjaro 2024 | 1.2 s (dev server) |

## Screenshots (`docs/uat/drafts/`)

`drift-1440.png`, `hcp-panel-1440.png`, `call-plan-1440-switching-out.png`, `call-plan-390-cards.png`,
`hcp-panel-390.png`, `drift-390-ohio-went-to.png`.

## Left for later

- The call plan has no city filter of its own: a city is picked in the top bar's territory picker, which
  the plan follows.
- Two competitors without their own hue (for example Wegovy and Byetta) would both be gray in the panel's
  history chart; the legend, end labels and table view still tell them apart.
