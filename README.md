# Target Drift

How fast a static HCP target list goes stale, measured on 1.44 million real Medicare Part D prescriber rows in your browser, with a call plan, a score you can take apart, a what if that waits for approval, and an Ask panel that shows its SQL.

**Live:** https://roboht.github.io/target-drift/
**Ask, with an answer already open:** https://roboht.github.io/target-drift/#/ask?brand=2&year=2024&q=Where+did+the+prescribers+we+lost+go%3F

Independent demo by Robin Zhong. Not affiliated with ODAIA or CMS. Public data only, no prescriber names shown.

![Drift: of the 15,708 HCPs on the 2022 Trulicity list, 63% are still on it in 2024, and the list now holds 35% of Trulicity volume instead of 50%](docs/uat/01-drift.png)

## Why I built it

Pharma commercial teams still plan calls from target lists built once a year, and ODAIA's pitch is that those lists go stale while a scored, explained, continuously updated list does not. Its platform demo shows the pieces: a weekly call plan inside the CRM where rank is not the same as the score, a score breakdown with weighted factors and sources, and an agent that answers questions like "Where did the prescribers we lost go?" with a number, a chart and a next step that needs approval. None of that can be tried by someone outside a pharma company, because the product runs on licensed data and the Opportunity Analysis that shows the drift is a two to four week services engagement.

Public Medicare data is enough to measure the drift itself. CMS publishes every prescriber's Part D claims by drug and year, so I pulled the GLP-1/GIP class for 2019 to 2024 and asked the question a brand team would ask about Trulicity, the brand losing ground to Mounjaro and Ozempic.

| Question | Answer on public Part D data |
| --- | --- |
| A Trulicity list built from 2022 volume (deciles 6 to 10, the writers behind the top half of volume): who is still on it in 2024? | 9,905 of 15,708 HCPs (63%). 4,446 fell below the cut and 1,357 dropped under the 11 claim reporting floor. |
| How much of 2024 Trulicity volume does that old list still hold? | 35%, against 50% for the same rule rebuilt on 2024 data, which has 9,592 HCPs the old list misses. |
| How fast does a list decay? | A list built one year earlier keeps 71% of its HCPs, two years 63%, five years 53%; the volume it holds falls from 50% to 18%. |
| Where did the volume go? | Of the 109,569 HCPs who wrote Trulicity in 2023, 41,363 wrote less of it in 2024 while their Mounjaro claims rose. |

So this demo is a working version of that analysis, plus the call plan, the score breakdown, the what if and the questions, all computed in the browser from the public files, with every number traceable to a query.

## What it does

- **Drift.** Pick a brand, a list year and a decile cut, or paste your own NPIs (matched in the browser through a salted hash; nothing is uploaded). See who is still on the list, who fell out, who lapsed, where their volume went, who the list misses, and how fast lists of every age go stale.
- **Call plan.** A ranked plan for any territory (national, region, state, city): a 0 to 10 opportunity score with a tier, an observed segment (grower, shrinker, new writer, lapsed, switch in, switch out, untapped), and a reason to see each HCP generated from the numbers, for example "Trulicity fell from 1,894 to 1,561 claims while Ozempic rose from 112 to 300." Rank adds the value of the next call to the score, so an HCP switching to a competitor can rank above a steady loyalist with a higher score. 125,706 HCPs nationally, virtualized and keyboard navigable.
- **HCP panel.** The score taken apart: six weighted factors with their values, percentiles and contributions, how each is computed, why the rank differs from the score, the brand against its top competitors by year, and the sources.
- **What if.** Reweight the score and see how many HCPs change tier and why, then send the change for approval. The call plan keeps the old weights until someone approves it.
- **Ask.** Questions such as "Which states slipped this year, and why?", "Why does HCP 6K8J38 have this score?" or "What if we weight GLP-1 growth more heavily?" are answered by nine tested skills. Every answer has a narrative whose numbers all come from the skill's result, a chart, the sources, the SQL that ran, an answer id that is the same every time the same question is asked, and one next step. Questions the data cannot answer (NBRx, payer mix, years after 2024, names, patients, other classes, price) are refused with the reason and the closest question it can answer.
- **Data & method.** Sources, caveats, definitions, how names and NPIs are handled, load and query timings from your own session, the Ask evaluation, and a backtest of the score.

## How it works

```
data.cms.gov API                       pipeline/ (Python)                     Static site (GitHub Pages)
----------------                       ------------------                     --------------------------
Part D by Provider and Drug   --->     pull_partd.py: pages by found_rows,    fact.parquet  5.2 MB  1,439,897 rows
(GLP-1/GIP, 2019 to 2024,              bounded concurrency, backoff with      hcp.parquet   2.1 MB  253,669 HCPs, no names or NPIs
 1.47M rows, 303 requests)             jitter, Retry-After, atomic parts,     geo.parquet    15 KB  unsuppressed state totals
Part D by Geography and Drug  --->     resume, count and filter checks        meta.json
                                       build_data.py: products, pseudonyms,
                                       salted NPI hashes, typed Parquet       Browser: DuckDB-WASM (core 2.0.1) loads the files
                                                                              into tables; src/engine builds a feature table per
                                                                              brand and year; src/advisor answers questions;
                                                                              React renders. No server, no API key.
```

- **The engine** (`src/engine`) is TypeScript over SQL. One statement builds a feature table per brand and year (claims this year and last, class volume, share, top gaining and losing competitor, segment, six factor percentiles); scores, tiers and ranks are cheap queries over it for any weights. The same SQL runs in the browser (DuckDB-WASM) and in node tests (`@duckdb/node-api`), both on DuckDB core 2.0.1.
- **Ask** (`src/advisor`) has no language model in the decision path: a cue table routes a question to a skill with typed parameters, the skill runs SQL, and a quoter writes the narrative from the result and records where each number came from.
- **The app** (`web/src`) is React 19 with a small design system, virtualized tables, plain SVG charts with table views and text summaries, every view state in the URL, feature flags (`?ff=ask:off`), and a Diagnostics drawer with every query, its SQL and its time.

Measured in the browser on a 2019 laptop: the app is ready in about 5 s with the files cached (DuckDB-WASM is 8.7 MB gzipped, the data 7.3 MB), the first Drift report takes 2.5 s including the one time feature build, a national call plan page 220 ms, the HCP panel about 150 ms, a what if scenario about 0.4 s, and an Ask answer about 35 ms in node and under a second in the browser.

## How Ask was evaluated

`npm run eval` asks every question three times on the real data and checks the route, refusals, paraphrase consistency, determinism and grounding (every number in a narrative must appear in the skill's result). Two question sets were written by agents that never saw the router, and the second one only after a round of fixes, so its first run is the honest number. I also routed the same questions with a language model (`claude -p`) for comparison, offline.

| Set | Rules (the app) | LLM router (offline) | Hybrid: rules when sure, else the LLM |
| --- | --- | --- | --- |
| First blind set, 96 questions, first run | 86/96 (90%) | 91/96 (95%) | 88/96 (92%) |
| Second blind set, 75 questions, first run after a round of fixes | **54/75 (72%)** | **71/75 (95%)** | 61/75 (81%) |

The hand written set of 89 questions is the regression set; the rules pass all 89 after the fixes.

Across every set the rules gave the same answer id and narrative in all three runs, and every answer passed the grounding check; they answer in about 35 ms with the SQL included. The language model understood far more ways of asking (on the second blind set it routed 95% right against 72%), took about 2 s per question just to route, cost about $8 per thousand questions at list price, and on one question out of 185 gave a different route when the identical prompt was sent again.

The lesson I take from it is the design ODAIA describes for its own agent: let the model interpret the question into a typed skill call, validate it, cache it by normalized question so the same question returns the same answer, and let the engine produce every number. The live demo runs the rules only, because a static page has no key to call a model with and because questions never leave the browser. The full report, with every failing question and its diagnosis, is in [docs/evals/report.md](docs/evals/report.md); the misses of the second blind set are recorded, not fixed, so it stays a blind measure.

## How it was tested

| Check | Result |
| --- | --- |
| Unit tests (`npm test`, vitest on the real Parquet through node DuckDB) | 372 passed |
| Golden check: an independent pandas implementation of the spec (`pipeline/golden.py`) against the SQL, three brand years, all segment counts, tier counts, 6,000 sampled HCPs field by field, deciles, drift and scenario | no disagreement |
| Mutation test of the golden check: four plausible bugs injected into the SQL one at a time | three caught by the golden, the fourth (rounding) pinned by a unit test |
| Pipeline tests (`pytest`), including a fake CMS server with the silent 6,500 row cap, short pages, 429 with Retry-After, 503s, hangs, a TCP reset and a crash followed by a resume | 50 passed |
| End to end (Playwright, Chromium, production build): every view, keyboard paths, deep links, approval, upload, 390 px | 18 passed |
| Ask evaluation | see above |
| `bash scripts/ci.sh` runs all of it; `scripts/deploy.sh` refuses to publish if it fails | 221 s |

Screenshots of the acceptance run on the live site are in [docs/uat](docs/uat).

## Things I learned from the data and the tools

- **DuckDB-WASM downloads whole remote files by default,** even for `count(*)`, because `force_full_http_reads` defaults to true; opening the database with `filesystem: { forceFullHTTPReads: false }` restores range reads. This app loads its 7 MB once instead, which is faster at this size.
- **The CMS data API silently caps pages at 6,500 rows** (HTTP 200, no error) whatever `size` you ask for, and silently ignores a filter on a misspelled column, returning all 25 million rows. The puller pages by `found_rows`, asks for one row past the end, refuses a filter that matches everything, and checks every row against the filter.
- **Absolute growth labels are useless in a growing market.** A naive slope rule calls 161,397 GLP-1 prescribers "rising" in a class that grew about 34% a year, so the segments here are based on each HCP's own share of the class.
- **A decile cut lands inside a tie.** For the 2023 Trulicity list, 243 of the 414 HCPs with exactly 65 claims make the list, so membership at the margin depends on the tie rule (retention moves by about 1 in 1,000 between orders). The rule is fixed and documented.
- **A backtest needs an honest baseline.** "Random captures K/N of next year's growth" is wrong when new writers outside the ranked pool add much of that growth; with the corrected baseline the score beats static volume for Trulicity (7.8% of 2024 growth in the top 10% against 5.3%) but not for Mounjaro, which the Data & method page says plainly.
- **DuckDB's `round` is not JavaScript's.** It rounds the exact binary value with ties away from zero, so 0.85 becomes 0.8 in SQL and 0.9 with `Math.round(x * 10) / 10`; tiers are cut on rounded scores, so scores are only ever rounded in SQL.

## How it was built

With Claude Code, using agents for most of the implementation. I wrote the spec, the shared types and the rules for agents first, then ran thirteen agents in waves (research, then engine, Ask, pipeline and UI foundation in parallel, then the screens, the evaluation and two blind question sets), and reviewed each wave against the spec, the tests and the browser. [docs/how-it-was-built.md](docs/how-it-was-built.md) says what was delegated, how it was checked, and where I did not rely on the agents.

## Run it

```
git clone https://github.com/RobOHt/target-drift && cd target-drift
npm install
npm run dev                     # http://localhost:5191
npm test                        # unit, golden and Ask tests
npm run eval                    # Ask evaluation, report in docs/evals
bash scripts/ci.sh              # everything, including pytest and Playwright
python -I pipeline/pull_partd.py --help   # rebuild the raw data from the CMS API
```

## Data and privacy

Source: CMS Medicare Part D Prescribers by Provider and Drug and by Geography and Drug, data years 2019 to 2024 (the latest, published May 2026), retrieved 17 December 2026. Part D covers Medicare only, is annual and about 17 months behind, counts claims (fills and refills, no new to brand prescriptions), and omits any prescriber and drug with fewer than 11 claims, so a "new writer" here is newly visible at 11 or more claims and small or new brands are under represented. CMS publishes prescriber names; this app never ships or shows them. HCPs appear as stable six character ids with specialty and city, and NPIs you paste are hashed in your browser and never leave it.

MIT License.
