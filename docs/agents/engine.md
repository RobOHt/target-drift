# Engine agent notes (`src/engine`)

Working notes for the analytics engine: what is done, what is next, and every place where the
spec needed an interpretation. SPEC section numbers refer to `docs/SPEC.md`.

## Status

| Step | What | State |
|---|---|---|
| 1 | `format.ts` + `tests/format.test.ts` | done, 22 tests |
| 2 | `sql.ts`, `model.ts` (lit, names, feature build, score/tier/priority) + `tests/sql.test.ts` | done, 16 tests |
| 3 | `reasons.ts` + `tests/reasons.test.ts` (templates + every HCP of 4 brand-years) | done, 8 tests |
| 4 | `engine.ts`, `narrate.ts`, `npi.ts`, `rows.ts`, `index.ts`, `node-data.ts`, `db-wasm-node.ts` | done, engine tests in step 6 |
| 5 | `pipeline/golden.py`, `tests/golden/*.json`, `tests/golden.test.ts` | done, 20 tests, no disagreement |
| 6 | `tests/engine.test.ts`, `scripts/bench-engine.ts`, timings | done, 33 tests, timings below |

Next, if there is time: share the brand-independent half of the feature build (class totals, lead
product, class percentiles) across brands of the same year, so switching brand costs about half a
build; add a backtest golden.

## Using the engine (for the UI, Ask and eval agents)

```ts
import { createEngine, loadTables, DEFAULT_WEIGHTS } from '../src/engine';
const engine = createEngine(db, meta, { loadFile: (name) => fetch(`data/${name}`).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)) });
await engine.ensureFeatures(2, 2024);            // Trulicity 2024, about 1.5 s in WASM; cached
const plan = await engine.callPlan({ scope: { brand: 2, year: 2024, state: 'OH' }, weights: DEFAULT_WEIGHTS });
```

In node (tests, evals): `const { engine, db, meta } = await openNodeEngine()` from `src/engine/node-data.ts`.
Ask can query `feat_b{B}_y{Y}` (a view with exactly the SPEC 4 columns) and `feat_b{B}_y{Y}_stats`
(`writers, brand_writers, brand_claims, c1_median, c1_q75`) through `engine.sql()`, which accepts one
read only statement. Build score, tier and priority with `scoreExpr`, `tierExpr` and
`priorityExpr(score, c1_median)` from the index, so every number matches the call plan.

## Known facts checked against the shipped data

Checked with DuckDB 2.0.1 (python) on `web/public/data` (version `876655ff1a5b`):

| Fact | Given | Data |
|---|---|---|
| Trulicity 2023 claims / HCPs | 4,851,616 / 109,569 | same |
| Trulicity deciles 6 to 10, 2022 / 2023 / 2024 list sizes | 15,708 / 18,682 / 19,497 | same |
| 2022 list members in the 2024 list | 9,905 | same |
| 2023 list members in the 2024 list | 13,284 | **13,259** |
| 2023 writers who wrote less Trulicity in 2024 while Mounjaro rose | 41,363 | same |

The 13,284 figure cannot be reproduced. The decile 6 cut falls inside a tie group in every year
(2022: 72 of the 381 HCPs with 64 claims are in the list; 2023: 243 of 414 at 65; 2024: 474 of 643
at 51), so membership at the cut depends on the tie-break. SPEC 3.5 breaks ties by `hcp_id`,
which gives 13,259. Other orders give 13,259 to 13,280 (hcp_id desc 13,261, pid 13,263,
npi_hash 13,267, NPI 13,279, 20 random orders 13,259 to 13,280), and tie-aware variants
(whole tie group in or out) change the list sizes away from the given 18,682 and 19,497.
The given number most likely came from an earlier build with a different `hcp_id` order.
Tests assert 13,259. Worth a sentence in the README: a list cut inside a tie group is arbitrary
at the margin, about 1 in 1,000 list members.

## Interpretations of the spec (decide once, used by both the SQL and the golden)

- **Factor populations.** SPEC 3.2 says factors are computed over current writers (`c1 > 0`), and
  `brandTrend` "among HCPs with b0 > 0 or b1 > 0". Both hold: the brand trend population is
  `c1 > 0 and (b0 > 0 or b1 > 0)`. An HCP who stopped writing GLP-1 entirely (`c1 = 0`) is not ranked
  against current writers. Every factor is 0 for HCPs with `c1 = 0`.
- **q75 for untapped** is `quantile_cont(c1, 0.75)` (linear interpolation, the numpy default) over
  current writers in Y nationally. 2024: q75 = 117, median = 56.
- **Top gainer / loser** consider competitors with a positive gain (loser: negative gain) only, so they
  are NULL when no competitor moved that way, with `topGain` / `topLoss` = 0. Ties go to the lower
  product_id for both, and for the lead product.
- **New writer level** (High, Moderate, Low): among new writers of B in the same state, with
  `le` = number of them with `b1` at or below this HCP's and `n` = their count: High if `3 le > 2 n`,
  Moderate if `3 le > n`, else Low. This is "cume_dist above 2/3 / above 1/3" in integer arithmetic
  (no float third). Ties share the higher level; a state's only new writer is High.
- **Median for the lapsed boost** is stored in a one row companion table `feat_b{B}_y{Y}_stats`
  (`writers, brand_writers, brand_claims, c1_median, c1_q75`), built right after the feature table.
  The engine reads it once and passes `c1_median` to `priorityExpr(scoreSql, c1Median)` as a literal,
  so the feature table keeps exactly the SPEC 4 columns. DuckDB `median` interpolates (56.0 in 2024).
- **Score rounding** is DuckDB `round(x, 1)`, which rounds the exact binary value of the double and
  sends exact ties away from zero (checked against Python `Decimal(x).quantize(ROUND_HALF_UP)` on
  200k values, 0 differences). It is not `Math.round(x * 10) / 10`: for x = 0.85 (stored as
  0.84999999999999998) DuckDB gives 0.8 and the JS idiom gives 0.9; 57 of 200k random values differ.
  The tier is cut on the rounded score, so this decides tiers at the margin. Scores are therefore
  only ever computed in SQL; `format.ts` rounding is for display of numbers that are already rounded.

## Engine behaviour the spec leaves open (decided here, tested in tests/engine.test.ts)

- **Call plan population**: current writers (`c1 > 0`) in scope, `non_writer` excluded. The scope that
  ranks is everything in `Scope` (region, state, city, specialty group) plus `hcpIds` (an uploaded list
  is ranked within itself). `segments` is a view filter applied after ranking, so a row keeps its rank
  when chips toggle. `segmentCounts` counts current writers in scope by segment, before the segment
  filter, so `non_writer` has a count but is never listed; `total` is the number of rows the filters
  return. Every sort is descending (score, B claims, GLP-1 claims, share change) and ties fall back
  to the rank. `hcpIds: []` means an empty list, not "no filter".
- **Rank note**: "Ranked 7th in Ohio with score 7.7: switch out risk adds 1.5." when the HCP has a
  boost; "...; N HCPs with a lower score but a segment boost rank above it." when it has none and
  others jumped it; "Not ranked ..." with the reason when it is outside the plan (no GLP-1 claims,
  non writer, or outside the scope). HCPs outside U(Y) still open, with zeros.
- **HCP history**: B plus the 3 competitors with the most claims in Y (then the most claims over all
  years, then product_id); class claims by year are all 14 products.
- **Deciles**: `deciles(scope)` recomputes the cumulative deciles among the B writers in scope
  ("how concentrated is Ozempic in Ohio"). Drift lists use national deciles and then keep the members
  in scope; capture shares are of B's Y volume in scope.
- **Drift of an uploaded list**: claims are compared with Y - 1 (there is no base year); `lapsed`
  then includes uploaded HCPs who never wrote B. Stories: the 5 largest B losses (ties hcp_id), the 5
  missing HCPs with the most B claims in Y. The curve skips base years with an empty list (Mounjaro
  starts in 2022). Each report uses its own temp table, so concurrent reports cannot clobber each other.
- **Scenario**: totals over every current writer in scope (non writers included, as SPEC 3.7 says).
  Movers are the 10 largest score changes each way (rounded change, then unrounded, then hcp_id), not
  only tier changers. The driver is the factor with the largest |F (w_to / sum_to - w_from / sum_from)|,
  ties to the earlier factor. Up means a better tier (D to C is up).
- **Backtest**: pool N = current B writers plus untapped HCPs in T; K = round(N / 10); growth capture
  = positive B changes T to T+1 at the top K over positive B changes at every HCP; loss capture =
  declines at the top K of the risk segments (by priority, and by score) or the top K by B volume
  over all declines. A year without T+1 returns `[]`.
- **Random baseline (deviation from SPEC 3.8, please update the spec)**: the spec says random = K / N.
  That is the expected capture of K random pool members only if all growth happens in the pool, but
  new writers outside it (non writers in T) add a lot of claims. The engine reports
  random = K / N x (pool's share of the change): for Trulicity 2023 growth 4.8%, not 10%. With K / N,
  random "beat" every order (score 7.8%, priority 7.0%, static volume 5.3%); with the honest baseline
  score order wins. For loss it equals K / N, since every decline happens at a T writer.
- **NPI matching**: inputs are trimmed and unquoted, deduplicated, checked (10 digits, Luhn with
  prefix 80840) and hashed in JS with WebCrypto, so NPIs never enter SQL or the query log. Matches come
  back in input order. `npi_hash.parquet` is fetched through `options.loadFile` on first use.
- **pid lookup** forgives case, spaces and dashes, and reads O as 0 and I or L as 1 (Crockford).

## Golden check (step 5)

`pipeline/golden.py` implements SPEC 3 in pandas from the spec text: pivots of claims per product,
`rank(method="max") / n` for cume_dist, `np.percentile` for q75, `np.select` for the segment rules,
`Decimal.quantize(ROUND_HALF_UP)` for DuckDB rounding, Python sets for the drift lists. It writes
`tests/golden/{trulicity_2024,mounjaro_2024,ozempic_2022}.json` (440 KB each, seed 20241218).

Result: **no disagreement**. Over the 3 brand-years: universe, all 9 segment counts, tier counts,
median and q75, every field of 6,000 sampled HCPs (doubles within 1e-9, everything else equal), decile
tables, the scenario's up/down/same, 4x4 matrix and 10 top movers each way, and both Trulicity drift
reports (sizes, kept, fell out, lapsed, captures, decliners, lost claims, where it went, missing tier
A, story HCPs) all match.

Because a golden that never fails proves little, it was mutation tested: four plausible bugs were
injected into `sql.ts` one at a time. Ties of the top competitor sent to the higher product_id: 3
golden tests fail. Brand trend percentile over all HCPs instead of current writers: 11 fail. Growth
measured against `max(c0, 1)` instead of `max(c0, 11)`: 11 fail. Rounding as `round(x * 10) / 10`
instead of `round(x, 1)`: 0 fail, because no score in these brand-years lies within float error of a
.x5 tie; that rule is pinned by a unit test in `tests/sql.test.ts` instead.

Differences found while building the two implementations, before the golden ran, and why:
1. **Rounding** (see "Score rounding" above): probing DuckDB 2.0.1 showed it rounds the exact binary
   value with ties away from zero. That is neither numpy's `round` (half to even) nor the JS idiom
   `Math.round(x * 10) / 10` (57 differences in 200k random values), so a golden written with either
   would disagree with the SQL on rare scores. The SQL follows the spec (`round` is DuckDB's); the
   golden implements the same rule with `Decimal.quantize`, and JS never re-rounds a score.
2. **Known fact 13,284** (2023 list members still on the 2024 list): the data and the spec's tie rule
   give 13,259 in both implementations; see "Known facts".
3. **Random baseline** of the backtest: see above; a spec issue, not a code bug.

## Performance notes

Measured on this laptop while other agents were running builds and tests, so numbers vary by about
25 percent between runs. "WASM" is DuckDB-WASM 1.33.1-dev136.0 (core 2.0.1, single thread) run in node
through its blocking bindings (`src/engine/db-wasm-node.ts`), the same engine the browser runs.

1. **Percentiles.** The first feature build used five `cume_dist()` windows: 1.8 s single threaded in
   native node (each window sorted 220k rows carrying ~25 columns, 160 to 240 ms each, plus a final
   sort, 140 ms). Each percentile factor is now a lookup built from counts of distinct values
   (`cumeDistLookup` in `sql.ts`): 513 distinct `b1`, 1,466 `c1`, 67,869 `ds`, 28,188 growth rates for
   Trulicity 2024. Same definition (rows at or below / rows), bit for bit equal to `cume_dist()`
   (tested on all 221,708 rows). Native single thread: 0.7 s.
2. **WASM is 2 to 4x slower than native single thread**, and the first WASM build was 3.1 s. Stage
   timings in WASM: nine `arg_max` aggregates for the top competitor and lead product 1.2 s; joining
   the six hcp attribute strings 0.45 s (with only `hcp_id` it is 0.04 s: the cost is copying strings);
   the CTE `classified`, referenced 7 times, was recomputed instead of reused.
3. **Fixes.** (a) Top gainer, loser and lead product are found with one `max()` over a packed BIGINT key
   `(amount * 16 + 15 - product_id) * 2^20 + k1` (largest amount, ties to the lower product_id, k1 rides
   along): 3 `max()` instead of 9 `arg_max`, 0.2 s instead of 1.2 s in WASM, identical results (tests
   compare with a `row_number()` implementation). (b) `classified AS MATERIALIZED`. (c) The numbers go in
   `feat_b{B}_y{Y}_core`; `feat_b{B}_y{Y}` is a view with exactly the SPEC 4 columns that joins the hcp
   attributes, and DuckDB reads only the attribute columns a query uses (a filtered aggregate over the
   view: 33 ms in WASM; a point lookup: 54 ms).
4. **Call plan.** A `row_number()` window over the 125,706 national plan rows took 120 to 230 ms native.
   The default page (rank order, all segments) is now a top-N in plan order whose ranks are the offset
   plus the position in the page (exact, no window). Segment filters, other sorts and deep pages use a
   ranked plan table built once per (brand, year, weights, scope) and cached (4 plans, LRU). The HCP
   panel counts the rows ahead of one HCP instead of ranking everyone.

### Benchmark (`npx tsx scripts/bench-engine.ts --runs 5`)

Median of 5 runs in ms, first run in brackets where it differs by over 20%. Intel i5-9400H (8 threads),
16 GB, node 22.16, data 876655ff1a5b, Trulicity 2024 national unless stated. Other agents' builds and
tests kept the CPU at 46 to 60% busy during this run (100% during an earlier one), so these are upper
bounds; on a quiet machine the WASM feature build measured 1.28 to 1.52 s.

| operation | budget | wasm | native, 1 thread | native |
|---|---|---|---|---|
| load tables | | 1966 | 238 | 130 |
| ensureFeatures Trulicity 2024 | 1.5 s | 1949 (2549) | 1032 | 518 |
| callPlan national, rank order | 300 ms | 263 (449) | 106 | 91 |
| callPlan Ohio, rank order | 300 ms | 104 | 53 | 74 |
| callPlan national, segment filter, new plan | 300 ms | 447 (761) | 226 | 216 |
| callPlan national, segment filter, next page | 300 ms | 125 | 63 | 78 |
| hcpDetail | | 51 (71) | 41 | 59 (201) |
| drift, 2022 list | | 676 | 355 | 251 |
| driftCurve | | 700 | 434 | 150 |
| scenario | 1 s | 439 | 289 (223) | 370 |
| backtest Trulicity 2023 (first run builds 2023) | | 895 (1876) | 460 (1548) | 304 (1174) |
| deciles | | 137 | 109 | 67 |

Against the browser budgets: call plan pages in rank order, cached plan pages, the Ohio plan and the
scenario are inside them. The feature build is not reliably under 1.5 s in WASM (1.3 to 1.5 s quiet,
about 2 s on a busy machine, 2.5 s for the very first build), and the first page with a segment filter
(which ranks the whole national plan once) takes 450 ms; later pages of that plan take 125 ms.
Next steps if the budget is firm: share the brand independent half of the build across brands of a
year (`by_product` and the class percentiles, about 40% of the work), and build the ranked plan in the
background after the first page.
