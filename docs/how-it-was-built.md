# How Target Drift was built

Built with Claude Code between the evening of 17 December and the afternoon of 18 December 2026. One lead session did the product research synthesis, wrote the spec, the shared types, the agent rules and the data build, made the decisions, reviewed every wave and integrated it. Thirteen subagents did the research and most of the implementation, in waves, several at a time.

## What was delegated

| Wave | Agents (in parallel) | What each produced |
| --- | --- | --- |
| Research | product surface; people and contacts; domain and public data | a map of everything ODAIA shows the public (demo videos with timestamped screens, 27 rough edges); who builds what; Part D, Open Payments and NPPES checked hands on, a resilient pull of 1.47M rows, DuckDB-WASM measured in the browser |
| Lead | | the spec (`docs/SPEC.md`), `src/engine/types.ts`, `AGENTS.md`, the data build (`pipeline/build_data.py`), the DuckDB adapters, a browser spike proving DuckDB-WASM loads the data |
| 1 | engine; Ask; pipeline and CI; UI foundation | the SQL engine with an independent golden check; the router, skills and narratives with 241 tests; the CMS puller with a fake server test suite, `ci.sh`, `deploy.sh`, Playwright; the shell, design system, charts, boot, Data & method |
| 2 | Drift, Call plan and HCP panel; What if, Ask and method sections; Ask evaluation; a blind question set | the five screens with 17 end to end tests; the eval harness, an LLM router comparison through `claude -p`; 96 questions written without seeing the router |
| Fix | Ask fixes; a second blind set | every routing miss and weak answer fixed with a test that failed first; 75 new questions, scored once on frozen code |

## How the codebase was set up so agents could work in it

- **Contracts before code.** The spec defines every number on screen, and `types.ts` defined every shape crossing between engine, Ask and UI before any agent started, so four agents could build against each other at the same time.
- **Ownership by path.** Each agent's brief listed the only paths it could edit; views were split into one file each and the links between views (`web/src/lib/actions.ts`) were written by the lead first, so two UI agents never edited the same file.
- **Rules that prevent whole classes of bugs.** `AGENTS.md` pins DuckDB to one core version in browser and tests, requires numeric outputs cast to INTEGER or DOUBLE, forbids user text in SQL except through `lit()`, forbids names and NPIs anywhere, and forbids hard coded numbers in copy.
- **Isolation for parallel runs.** Agents that built and tested at the same time used their own build folders, ports and browser tabs.
- **Progress logs.** Each agent kept `docs/agents/<name>.md` current (done, next, decisions). The laptop hibernates at midnight; two agents were cut off mid task and the next wave picked up from their logs and the tests.

## How the output was reviewed

- **An independent second implementation.** `pipeline/golden.py` reimplements the spec in pandas from the spec text, without reading the SQL. It agrees with the engine on every segment count, tier count, 6,000 sampled HCPs field by field, the deciles, drift and scenario. Because a check that never fails proves little, four plausible bugs were injected into the SQL; the golden caught three, and the fourth (rounding) is pinned by a unit test.
- **Blind questions.** Two question sets were written by agents that were not allowed to read the router or its scores. The second was written after the fix round and scored once on frozen code, and its misses are recorded instead of fixed, so it stays a fair measure.
- **Disagreements were investigated, not smoothed over.** The engine agent could not reproduce one number from my exploration (13,284 list members kept); it traced the difference to a tie at the decile cut and a different tie order, and the spec now documents the tie rule and the size of the effect. It also showed that the backtest baseline I had specified flattered "random", and the spec was corrected.
- **The browser.** Each UI agent walked its flows at 1440 and 390 px in a real browser; the lead walked the whole app again before release, and the acceptance run on the live site is in `docs/uat`.
- **One gate.** `scripts/ci.sh` runs typecheck, 372 unit tests, 50 pipeline tests, the build and 18 end to end tests, and `scripts/deploy.sh` will not publish if it fails.

## Where I did not rely on the agents

- **The problem and the data.** The project comes from watching the product's own screens and from measuring the public data: what can be claimed from annual, suppressed, Medicare only claims, and what cannot (no NBRx, segments described as observed, not predicted).
- **The definitions.** Segment rules, the score's factors and weights, rank boosts and the decile rule were decided in the spec first; agents implemented them and flagged where the spec was ambiguous, and those calls were made in the spec, not in code.
- **Privacy.** No names or NPIs in the shipped data or the UI, pseudonymous ids, and NPI matching through a salted hash in the browser.
- **The two product decisions the eval exposed:** what "this year" means when the year picker is not on the latest year, and that requests to act get help rather than a refusal.
- **What to claim.** The language model router beat the rules on new phrasings, and the README says so instead of tuning the rules to the test sets. Every number in the README was checked against the data or the reports before release; one illustrative example in a draft was replaced with a real one from the engine.
