# Working in this repo (for coding agents and people)

Target Drift is a static React + TypeScript app that runs DuckDB-WASM over public Medicare Part D data in the browser. `docs/SPEC.md` is the source of truth for every definition and screen. Read it before changing behaviour, and update it in the same change when behaviour changes.

## Layout and ownership

| Path | What | Notes |
|---|---|---|
| `pipeline/` | Python: CMS puller, data build, golden values | `python -I pipeline/build_data.py` rebuilds `web/public/data` from `data/raw` (gitignored) |
| `web/public/data/` | shipped Parquet and `meta.json` | generated, committed, never hand edited |
| `src/engine/` | the engine: DuckDB adapters, SQL builders, features, segments, score, reasons, drift, scenario | runs in browser and node; no DOM, no React |
| `src/advisor/` | Ask: router, refusals, skills, narratives, answer ids | depends on `src/engine` only through `types.ts` and the `Engine` interface |
| `web/src/` | the React app | talks to the engine only through the `Engine` interface |
| `tests/` | vitest, node DuckDB on the real Parquet | `npm test` |
| `pipeline/tests/` | pytest | `python -m pytest pipeline/tests -q` |
| `e2e/` | Playwright against `vite preview` | `npm run e2e` |
| `eval/` | Ask evaluation and the offline LLM router comparison | `npm run eval`, report in `docs/evals/` |
| `docs/` | SPEC, method notes, UAT screenshots, eval reports | |

## Rules

- **Types first.** `src/engine/types.ts` is the contract. Add fields there before using them on either side.
- **One SQL dialect.** Browser and tests both run DuckDB core 2.0.1 (`@duckdb/duckdb-wasm@1.33.1-dev136.0`, `@duckdb/node-api@2.0.1-r.1`). Keep versions pinned. Cast every numeric output to `INTEGER` or `DOUBLE`. Quote the column name `"year"` when aliasing.
- **No user text in SQL** except through `lit()` in `src/engine/sql.ts`.
- **Every number on screen is computed.** No hard coded figures in UI copy; headline sentences are built from engine results. Tests check generated text for `NaN`, `undefined`, `-0`, unfilled slots and unit mixups.
- **Privacy.** Never ship or display prescriber names or NPIs. Show `pid`, specialty, city, state.
- **No language model in the decision path.** Ask is deterministic; the same question gives the same answer id.
- **Independent demo.** No ODAIA names, logos or product terms in the UI.
- **Copy style.** Plain and specific; no em or en dashes as separators, no exclamation marks, no emojis.
- **Done means tested.** `npm run typecheck && npm test` pass before you hand back; add tests with every behaviour.

## Commands

```
npm install
python -I pipeline/build_data.py      # rebuild data (needs data/raw)
npm run dev                           # http://localhost:5191
npm run build && npm run preview      # http://localhost:4191
npm run typecheck && npm test
npm run e2e
npm run eval
bash scripts/ci.sh                    # everything, used by deploy
```
