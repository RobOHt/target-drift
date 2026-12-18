# Target Drift: specification

This is the source of truth for what the app computes and shows. Code follows this file; if code and this file disagree, fix one of them in the same change and say which.

## 1. What it is, for whom

An in browser opportunity analysis for a pharma brand team, on public Medicare Part D prescribing data for the GLP-1/GIP class (2019 to 2024). It answers the questions a commercial team asks ODAIA style products, with every number computed in the browser and traceable to SQL:

1. **Drift.** How fast does a static target list go stale? Pick a brand and a decile list built in a past year, see what those HCPs did since, and who the list misses.
2. **Call plan.** A ranked list per territory with a 0 to 10 opportunity score, a segment, a generated "why see this HCP" reason, and a breakdown of the score.
3. **What if.** Reweight the score, see how many HCPs change tier and why, send the change for approval.
4. **Ask.** Plain language questions answered by deterministic skills; same question, same answer; out of scope questions refused with the reason.
5. **Data & method.** Sources, caveats, definitions, performance, evals.

Independent demo by Robin Zhong. Not affiliated with ODAIA or CMS. No ODAIA product names in the UI (say "opportunity score", not PowerScore; "Ask", not Advisor).

Readers who matter: a pharma commercial lead (does it make sense?), ODAIA's CTO and ML director (is the engineering sound, measured, tested?), ODAIA's CPO (is the agent grounded and governed?).

## 2. Data contract (`web/public/data`, built by `pipeline/build_data.py`)

| File | Columns | Notes |
|---|---|---|
| `fact.parquet` | `hcp_id UINTEGER, year USMALLINT, product_id UTINYINT, claims UINTEGER` | 1,439,897 rows. One row per HCP x product x year with at least 11 claims (CMS suppresses smaller cells, so a missing row means 0 to 10 claims). Sorted by product_id, year, hcp_id. |
| `hcp.parquet` | `hcp_id UINTEGER, pid VARCHAR, specialty VARCHAR, specialty_group VARCHAR, city VARCHAR, state VARCHAR, region VARCHAR` | 253,669 HCPs. `pid` is a 6 character pseudonymous id (Crockford base32 of a salted sha256 of the NPI), unique. Names and NPIs are never shipped. `region` is the Census region or `Other`. Attributes come from the HCP's latest visible year. |
| `npi_hash.parquet` | `hcp_id UINTEGER, npi_hash VARCHAR` | First 16 hex chars of `sha256("target-drift-v1:" + npi)`. Loaded only when a user matches their own NPI list. |
| `geo.parquet` | `level VARCHAR ('national'/'state'), state VARCHAR ('US' or code), year USMALLINT, product_id UTINYINT, claims UINTEGER, prescribers UINTEGER` | Unsuppressed totals from the Geography and Drug files. Use these for national and state shares. `prescribers` can double count across pack sizes; do not use it for shares. |
| `meta.json` | products (id, name, molecule, maker, form, brands, byYear claims vs national), states (code, name, region, hcps), specialtyGroups, years, latestYear, yearsDetail (coverage), sources, files (bytes, sha256), version | Load first; `version` busts caches and goes into answer ids. |

Products (product_id): 0 Ozempic, 1 Mounjaro, 2 Trulicity, 3 Rybelsus, 4 Victoza (2-Pak and 3-Pak), 5 Liraglutide (generic), 6 Bydureon (all pens), 7 Byetta, 8 Soliqua, 9 Xultophy, 10 Adlyxin, 11 Wegovy, 12 Zepbound, 13 Saxenda. The class (market basket) is all 14.

Caveats that the UI must state where they matter (Data & method page lists all of them):
- Medicare Part D only (about 80% of Medicare beneficiaries); no commercial, Medicaid or cash.
- Annual data; the latest year is 2024, published May 2026, about 17 months after year end.
- Claims count fills and refills; there is no NRx, NBRx or new patient measure.
- Cells under 11 claims are not reported, so a "new writer" is "newly visible at 11 or more claims", and small or new brands are under represented (2024: the prescriber file holds 89% of national GLP-1 claims, but far less for Wegovy, Zepbound and generic liraglutide).
- Weight loss use is excluded from Part D, so Wegovy and Zepbound rows reflect other indications.
- Prescriber names are published by CMS; this app does not show them.

## 3. Definitions

Brand `B` = the selected product. Analysis year `Y` in 2020..2024 (default 2024), prior year `P = Y - 1`. For HCP `h`:

- `b1`, `b0` = claims of B in Y, P (0 when no row).
- `c1`, `c0` = claims of all 14 products in Y, P (class volume).
- `s1 = b1 / c1` if `c1 > 0` else 0; `s0 = b0 / c0` if `c0 > 0` else 0 (B's share of the HCP's own GLP-1 claims).
- `ds = s1 - s0` (share change; display as points, `ds * 100` pts).
- For each competitor `k != B`: `k1`, `k0`, `gain_k = k1 - k0`. `topGainer` = argmax gain (ties: lower product_id), `topGain` = its gain. `topLoser` = argmin gain, `topLoss = -min gain`.
- Universe `U(Y)`: HCPs with `c1 > 0 or c0 > 0`. Current writers: `c1 > 0`.

### 3.1 Segments (first match wins)

| Segment | Rule | Kind |
|---|---|---|
| `lapsed` | `b0 > 0 and b1 = 0` | risk |
| `new_writer` | `b0 = 0 and b1 > 0` | new |
| `switch_out` | `b0 > 0 and b1 < b0 and ds <= -0.05 and topGain >= max(11, 0.5 * (b0 - b1))` | risk |
| `switch_in` | `b0 > 0 and b1 > b0 and ds >= 0.05 and topLoss >= max(11, 0.5 * (b1 - b0))` | growth |
| `grower` | `b0 > 0 and b1 > 0 and ds >= 0.05` | growth |
| `shrinker` | `b0 > 0 and b1 > 0 and ds <= -0.05` | risk |
| `steady` | `b0 > 0 and b1 > 0` | watch |
| `untapped` | `b0 = 0 and b1 = 0 and c1 >= q75` where q75 = 75th percentile of `c1` over HCPs with `c1 > 0` in year Y, nationally | opportunity |
| `non_writer` | everything else | none |

Segments are descriptive (observed Y versus P), not predictions; the UI says "observed".

### 3.2 Opportunity score (0 to 10)

Six factors, each 0 to 100, computed over current writers (`c1 > 0`) nationally for (B, Y). `cume_dist` is DuckDB's `cume_dist()` (fraction of rows at or below the value).

| Group | Factor key | Label | Value | Default weight |
|---|---|---|---|---|
| Current value | `brandVolume` | B volume | `100 * cume_dist(b1)` among HCPs with `b1 > 0`; 0 if `b1 = 0` | 25 |
| Current value | `brandTrend` | B share trend | `100 * cume_dist(ds)` among HCPs with `b0 > 0 or b1 > 0`; 0 otherwise | 20 |
| Current value | `brandShare` | B share of GLP-1 | `100 * s1` | 15 |
| Potential | `classVolume` | GLP-1 volume | `100 * cume_dist(c1)` | 20 |
| Potential | `switchOpportunity` | Competitor volume | `100 * cume_dist(c1 - b1)` | 12 |
| Potential | `classGrowth` | GLP-1 growth | `100 * cume_dist((c1 - c0) / greatest(c0, 11))` | 8 |

`score = round(sum(w_i * F_i) / sum(w_i) / 10, 1)`. Weights are integers that the UI keeps summing to 100. HCPs with `c1 = 0` have score 0 and are not in call plans.

Tiers: A `score >= 7.5`, B `>= 5.5`, C `>= 3.5`, D below.

### 3.3 Rank (call plan order)

Rank is not the score. It adds the value of the next call:

`priority = score + boost(segment)`, with boosts switch_out 1.5, new_writer 1.0, untapped 1.0, shrinker 0.75, lapsed 0.5 if `c1 >= median(c1)` else 0, switch_in 0.25, grower 0.25, steady 0. `non_writer` is excluded.

Rank = `row_number() over (order by priority desc, score desc, c1 desc, hcp_id)` within the call plan's scope (territory filter applied before ranking). The HCP panel explains a rank that differs from the score order ("Ranked 3rd with score 6.9: switch out risk adds 1.5").

### 3.4 Reasons ("Why see this HCP?")

`reasonFor(row, ctx)` in `src/engine/reasons.ts` returns `{ kind, title, text, facts }`, generated only from the row's numbers. Templates (B and competitor are product names; numbers formatted by `format.ts`):

- switch_out (risk), title `Switching to {comp}`: `{B} fell from {b0} to {b1} claims while {comp} rose from {k0} to {k1}. {B} share of this HCP's GLP-1 claims fell {pts} pts to {s1}.`
- switch_in (growth), `Winning from {comp}`: `{B} rose from {b0} to {b1} claims as {comp} fell from {k0} to {k1}. Share up {pts} pts to {s1}.`
- grower (growth), `Gaining share`: `{B} share up {pts} pts to {s1} ({b0} to {b1} claims) while this HCP's GLP-1 claims {changed}.`
- shrinker (risk), `Losing share`: `{B} share down {pts} pts to {s1} ({b0} to {b1} claims) while this HCP's GLP-1 claims {changed}.`
- new_writer (new), `New {B} writer`: `Started writing {B} in {Y} with {b1} claims, {level} among new {B} writers in {state}.` level = High (top third by b1 among new writers in the same state), Moderate, Low.
- lapsed (risk), `{B} below the reporting floor`: `{B} fell under 11 claims after {b0} in {P}, while this HCP wrote {c1} GLP-1 claims in {Y}.`
- untapped (opportunity), `Large GLP-1 writer, no {B}`: `Writes {c1} GLP-1 claims a year (top {pct} nationally) and none are {B}. {lead} leads with {leadShare}.`
- steady (watch), `Steady`: `{B} steady at {b1} claims, {s1} of this HCP's GLP-1 claims ({signedPts}).`

Formatting (`src/engine/format.ts`, unit tested): integers with thousands separators; shares as whole percent (`41%`, one decimal under 1%: `0.6%`); share changes in points (`6 pts`); relative changes in percent with one decimal under 10 (`4.2%`, `38%`); `changed` reads `grew 12%`, `fell 4.2%` or `held flat` (within 1%). Never output `NaN`, `undefined`, `Infinity`, `-0`, an unfilled `{slot}` or `[slot]`, or a doubled space. A test runs `reasonFor` over every HCP of several (B, Y) pairs and checks all of this.

### 3.5 Deciles and lists

Cumulative volume deciles for brand B in year T: order B writers by claims desc (ties: hcp_id); `before` = share of B volume written by HCPs ranked above; `decile = 10 - floor(before * 10)`. The cut for a decile usually falls inside a group of HCPs with the same claims (for Trulicity, 243 of 414 HCPs at 65 claims make the 2023 deciles 6 to 10 list), so membership at the margin depends on the tie rule; the hcp_id rule makes it reproducible, and other orders move retention by at most about 1 in 1,000 list members (13,259 to 13,280 of 18,682). Decile 10 is the few writers behind the first 10% of volume. A list `{ kind: 'deciles', baseYear, minDecile }` is every B writer in baseYear with `decile >= minDecile` (minDecile 6 means the writers behind the top half of volume). A list `{ kind: 'npis', hcpIds }` comes from a user's uploaded NPIs (matched in browser through `npi_hash`).

### 3.6 Drift report (list versus year Y)

For a deciles list built in `baseYear < Y` with `minDecile`:
- `current` = the same rule applied in Y (same minDecile).
- Each list member is `kept` (in current), `fellOut` (not in current, `bY > 0`) or `lapsed` (`bY = 0`).
- Volume capture: list members' share of B's Y volume, versus the current list's share.
- Where it went: for members whose B claims fell between baseYear and Y, sum each competitor's claim change at those HCPs (baseYear to Y), and count members by their top gaining competitor ("switched toward").
- Missing: current members not in the list (count, their share of Y volume), and tier A HCPs (score in Y with default weights) not in the list.
- Stories: the 5 members with the largest B loss, and the 5 missing HCPs with the most B claims in Y, each with pid, specialty, city, state and numbers.
- Drift curve: for every base year from 2019 to Y-1, retention `|list ∩ current| / |list|` and volume capture; plus Y itself at 100%.

For an `npis` list the same report runs with the uploaded set as the list and the deciles rule (default minDecile 6) for `current`.

### 3.7 Scenario (what if)

Inputs: brand, year, scope filter, `from` weights, `to` weights. For every current writer in scope, compute score and tier under both. Output: counts moving up a tier, down a tier, unchanged; a 4x4 tier matrix; the 10 biggest movers each way with the factor that contributed most to the change (`(wTo_i - wFrom_i) * F_i / sum(w) / 10`, largest absolute), phrased like `Up 1.8: GLP-1 growth weight 8% to 25%, and this HCP is at the 97th percentile for GLP-1 growth.` Sending for approval stores `{ id, createdAt, brand, year, scope, from, to, summary, status: 'pending' }` in localStorage; approving makes `to` the active weights.

### 3.8 Backtest

Rank HCPs as of year T (features T vs T-1) and measure T+1 outcomes, for T = 2023 (and 2022): growth capture at K (K = 10% of current B writers plus untapped HCPs) is the share of all positive B claim changes from T to T+1 that falls in the top K. Compare score order, priority order, a static B volume order, and random. Report per brand for Ozempic, Mounjaro, Trulicity, Rybelsus. Also loss capture at K for Trulicity using priority among risk segments versus static volume.

The random baseline is `K / N x (the pool's share of the change)`, not `K / N` (corrected 2026-12-18 by the engine work): HCPs outside the pool (non writers in T) add a large share of next year's growth, so K random pool members capture K / N of the pool's part only. With the naive K / N, "random" beat every ordering for Trulicity, which was an artifact of the baseline.

## 4. Engine (`src/engine`)

`types.ts` holds every shared type and the `Engine` interface. `createEngine(db, meta)` in `engine.ts` implements it on any `Db` (browser or node). Feature tables are built once per (B, Y) as temp tables and cached; changing weights or filters reuses them. All SQL lives in `sql.ts` (builders, no string concatenation of user text except through `lit()`), so tests can run it in node. Numeric outputs are cast to INTEGER or DOUBLE.

Performance budgets in the browser (single thread, the measured laptop): building features for (B, Y) under 1.5 s; a call plan page under 300 ms; a scenario under 1 s; any Ask answer under 1.5 s.

Tables after `loadTables` (`src/engine/load.ts`): `fact`, `hcp`, `geo`, `products(product_id, name, molecule, maker)`.

Feature table, built by `ensureFeatures(B, Y)`, named `feat_b{B}_y{Y}` (for example `feat_b2_y2024`), one row per HCP in the universe U(Y), with exactly these columns (snake case of `HcpFeatures`), so Ask skills can query it through `engine.sql()`:

`hcp_id, pid, specialty, specialty_group, city, state, region, b1, b0, c1, c0, s1, s0, ds, top_gainer, top_gainer_k0, top_gainer_k1, top_loser, top_loser_k0, top_loser_k1, lead_product, lead_share, segment, f_brand_volume, f_brand_trend, f_brand_share, f_class_volume, f_switch_opportunity, f_class_growth, class_volume_pct, new_writer_level`

Counts and claims are INTEGER, ratios and factors DOUBLE, `top_gainer`, `top_loser`, `lead_product` INTEGER or NULL, `segment` and `new_writer_level` VARCHAR. Score, tier and priority are not stored, because they depend on weights; `sql.ts` exports `scoreExpr(weights)`, `tierExpr(scoreSql)` and `priorityExpr(scoreSql)` so every caller computes them the same way.

## 5. Ask (`src/advisor`)

`ask(engine, question, context)` returns an `Answer` (types in `src/engine/types.ts`). Pipeline: normalize, detect out of scope, extract entities (products, states, regions, years, specialties, pid, factors), score intents, build a `SkillCall { skill, params }`, run the skill through the engine, compose the narrative from the result. No language model in the decision path; the eval compares one offline.

Skills (`params` all optional except where noted; brand defaults to context brand, geography to context territory, year to context year):

| Skill | Example question | Engine call | Next step |
|---|---|---|---|
| `share_trend` | Is Trulicity gaining or losing share? | geo totals, B share of class by year (national or state) | open switch outs (losing) or new writers (gaining) |
| `lost_to` | Where did the prescribers we lost go? | HCPs with `b1 < b0`, competitor gains at them | prioritize the switch outs to the top competitor |
| `geo_slippage` | Which states slipped this year, and why? | state share change from geo; for the worst 3, lapsed versus shrinking versus competitor gain from prescriber rows | open the worst state's call plan |
| `explain_score` | Why does HCP 7F3A2C have a score of 8.4? (needs pid) | score breakdown and rank explanation | open the HCP |
| `what_if` | What if we weight GLP-1 growth more heavily? | scenario with the named factor's weight doubled, others scaled to keep 100 | send for approval |
| `new_writers` | Who started writing Mounjaro in Ohio? | new_writer segment | add them to this week's plan |
| `missed` | Which high value HCPs are we missing? | tier A not in last year's deciles 6 to 10 list | add them to the list |
| `concentration` | How concentrated is Ozempic prescribing? | deciles in Y | none |
| `drift` | How stale is our 2022 target list? | drift report | open Drift |

Out of scope, answered with the reason and the closest supported question: NBRx, NRx, new patients; commercial, Medicaid, cash, payer mix; years after 2024; prescriber names, NPI lookups, contact details; patient level questions; other drug classes; price, rebates, cost effectiveness. When a question matches two categories, the category whose cue comes first in the question wins.

Time words (decided 2026-12-18 after the blind set): relative years anchor on the year selected in the app, not on the calendar, because that is the year the user is looking at. "This year" is the selected year, "last year" the one before; "this month", "this week" and "this quarter" are answered with the selected year's annual data and a visible note ("Public data is annual, so this uses 2022 against 2021."). When the selected year is not the latest, the note says the latest public year too.

Requests to act ("email this to my manager", "add them to my plan", "schedule a call") and questions about data the app does not have (rep activity, calls, CRM, territories by rep) get a help answer, not a refusal: it says what Ask cannot do, why, and the closest thing it can (for example, What if and Send for approval for a plan change). Refusals are kept for the data limits listed above; the `unknown` category is not used.

Every answer has: the question, a progress line with timing, a narrative whose numbers all come from the skill result (an eval checks this), a small visual, a sources line, an `answerId` (FNV-1a 64 of skill, canonical params and data version, shown as 8 hex chars), the SQL that ran, a suggested next step with one action, and up to three follow up questions.

## 6. UI (`web/src`)

Top bar: app name, brand picker, year picker, territory picker (National, region, state, then city), tabs Drift, Call plan, What if, Ask, Data & method; right side Diagnostics and Approvals (with a pending count). Loading screen with real progress (engine download, data download, table build) and timings.

- **Drift (home):** a headline sentence with the key numbers; KPI tiles; kept / fell out / lapsed bar; where it went (competitor bars); drift curve; missing; stories; controls for base year and decile cut; NPI upload (CSV or pasted list, matched locally, never uploaded).
- **Call plan:** segment chips with counts, specialty and city filters, a virtualized table (rank, score with tier, HCP pid with specialty and city, why, B claims with change, share with change, GLP-1 claims, 2019 to 2024 sparkline), keyboard navigable; a row opens the HCP panel (score breakdown modeled on a factor list with weights, values, percentile bars and contributions; rank explanation; B versus top competitors by year; reasons; sources).
- **What if:** weight sliders grouped by Current value and Potential, presets, live preview of tier movement, top movers with reasons, Send for approval.
- **Ask:** suggested questions by persona (Brand, Sales, Analytics, Ops), an input, answer cards as in section 5, Show SQL, refusals styled distinctly.
- **Data & method:** sources with links, caveats, definitions, pseudonymization, performance (session query log p50 and p95, load timings), evals summary, build and data version, disclaimer.
- **Diagnostics drawer:** query log (label, ms, rows, SQL), feature flags with toggles.

Feature flags (`web/src/flags.ts`): `ask`, `whatIf`, `upload`, `backtest`, `diagnostics`, all on by default; override with `?ff=ask:off,upload:on` (persisted to localStorage).

Accessibility: semantic landmarks, every control labelled, visible focus, tab order, table rows reachable by keyboard (Enter opens, Escape closes), charts with a text summary, WCAG AA contrast, `prefers-reduced-motion` respected. Responsive at 1440, 1024, 768 and 390 px (table becomes cards on narrow screens).

Copy style: plain, specific, no em or en dashes as separators, no exclamation marks, no emojis.

## 7. Testing

- `tests/*.test.ts` (vitest, node DuckDB on the real Parquet): format, reasons (exhaustive), segments and scores against golden values, deciles, drift, scenario, router, skills, answer composition and grounding.
- `pipeline/golden.py` computes golden values with pandas, independently of the SQL (it must not reuse `sql.ts`), into `tests/golden/*.json`; `tests/golden.test.ts` compares.
- `pipeline/tests` (pytest): the CMS puller against a fake server (silent 6,500 cap, short last page, 429 with Retry-After, 5xx, timeouts, resume) and the build's validations.
- `e2e/*.spec.ts` (Playwright, Chromium, against `vite preview`): load, each tab's main flow, keyboard path in the call plan, Ask answers and a refusal, what if and approval, upload, narrow viewport.
- `eval/` the Ask evaluation (hand written set, blind set written without seeing the router, paraphrase consistency, grounding, refusals, and an offline LLM router comparison), report in `docs/evals/report.md`.
- `scripts/ci.sh` runs typecheck, vitest, pytest, build, e2e; `scripts/deploy.sh` refuses to publish when it fails.
