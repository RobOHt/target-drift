# Pipeline, tests and CI: agent notes

Owner: the pipeline agent. Scope: `pipeline/pull_partd.py`, `pipeline/pull_geo.py`, `pipeline/tests/**`,
the parameterisation of `pipeline/build_data.py`, `scripts/ci.sh`, `scripts/deploy.sh`,
`playwright.config.ts`, `e2e/smoke.spec.ts`, `.github/workflows/ci.yml`.

## Status

| # | Item | State |
|---|---|---|
| 1 | `pipeline/pull_partd.py` resilient puller | done; live checked (below), tests in item 3 |
| 2 | `pipeline/pull_geo.py` | done; live checked (below), tests in item 3 |
| 3 | `pipeline/tests/test_pull.py`, `test_pull_geo.py` (fake CMS server) | done: 39 tests, about 11 s, stable over 6 runs |
| 4 | `pipeline/tests/test_build.py` (+ build_data parameters) | done: 11 tests; refactor proven output identical |
| 5 | `scripts/ci.sh` | done; full green run 2026-12-17 (below) |
| 6 | `scripts/deploy.sh` | done; not run (repo does not exist yet); `bash -n` clean |
| 7 | `playwright.config.ts`, `e2e/smoke.spec.ts` | done: smoke passes (marker present in `web/src/shell/Shell.tsx`) |
| 8 | `.github/workflows/ci.yml` | done; YAML parsed; not run (no GitHub repo yet) |

## CMS API facts (measured 2026-12-17)

- `GET https://data.cms.gov/data-api/v1/dataset/<uuid>/data?size=&offset=` returns a JSON array of row
  objects, every value a string. `.../data/stats` with the same filters returns `{"found_rows", "total_rows"}`.
- Filters are JSON:API conditions, for example
  `filter[g][condition][path]=Gnrc_Name&filter[g][condition][operator]=IN&filter[g][condition][value][]=Semaglutide`.
- **A filter on a column that does not exist is silently ignored**: `found_rows` comes back equal to
  `total_rows` (25,401,870 rows for 2019). The puller refuses to run when a filtered query matches every row.
- Documented max page size is 5000; any size above 6500 is silently capped at 6500 with HTTP 200, so the
  end of the data must never be inferred from a short page. An offset past the end returns `[]` with 200.
- Responses are gzip encoded on request and carry `Content-Length`, so a truncated body raises
  `IncompleteRead` instead of parsing as a short page.
- Unknown dataset uuid: HTTP 404 with a plain text body (not retryable).
- Cold pages take 15 to 30 s, cached ones about 0.3 s. No documented rate limit; none hit at 8 concurrent
  requests (the original pull, `data/raw/partd/request_log.csv`, 303 requests, all 200 on the first attempt).
- Row key: (`Prscrbr_NPI`, `Brnd_Name`, `Gnrc_Name`) is unique per year (checked on 2019 and 2024 pulls).
- `GET https://data.cms.gov/data-api/v1/dataset-resources/<uuid>` lists the downloadable files of a dataset
  as `{"data": [{"name", "fileSize", "downloadURL"}]}`. For "by Geography and Drug" the CSV `fileSize`
  equals the byte size of the files in `data/raw/geo` for every year 2019 to 2024.
- The CSV host (Akamai) sends no `Content-Length` for identity encoding and ignores `Range` then; with
  `Accept-Encoding: gzip` it sends a 5.2 MB gzip body (14.3 MB decoded) with `Content-Length`. The decoded
  bytes are identical to the file in `data/raw/geo` (sha256 checked for 2024).

## `pipeline/pull_partd.py`

`python -I pipeline/pull_partd.py [--years 2019,...] [--column Gnrc_Name --values A,B] [--where COL=VAL]
[--size 5000] [--workers 4] [--dry-run] [--force] [--keep-parts]`; `--help` prints the full design notes.

- Counts first (`/data/stats`), then a page plan from `found_rows`; each page must deliver exactly
  `min(size, found_rows - offset)` rows. A short reply (the silent 6,500 cap, or a transient short page)
  is continued from where it stopped; an empty reply where rows are due is a failed attempt. A final
  probe at `offset=found_rows` must return `[]`.
- `HttpClient`: at most `--workers` requests in flight (1 to 16); retries 408, 425, 429, 5xx, resets,
  truncated bodies (Content-Length or gzip trailer), timeouts, and a total per attempt deadline.
  Backoff `uniform(0, min(cap, base * 2^(n-1)))` (full jitter); `Retry-After` (seconds or HTTP date)
  pauses every worker through a shared `Gate`; a Retry-After above `--max-retry-after` stops the run.
  The first page that fails for good cancels the rest of the run (fail fast); saved pages stay.
- Parts: `<out>/.parts/<year>-<fingerprint>/page-NNNNN.ndjson.gz`, atomic (temp, fsync, rename).
  The fingerprint hashes base URL, uuid, filter, size, found_rows, total_rows.
- Merge: only when rows == found_rows, no repeated (`Prscrbr_NPI`, `Brnd_Name`, `Gnrc_Name`), no row
  missing a key column, every row inside the filter (`=`/`IN` checked case-insensitively, like the API).
  Output lines are the API row plus `"year"` in compact JSON, the same format as the original pull.
  gzip headers carry no name or time, so the same rows give the same bytes.
- `pull_summary.json` keeps the original keys (`years[].year/uuid/found_rows/written/pages/seconds`,
  `generics`, `workers`, `size`) that `build_data.py` reads, plus fingerprint, sha256, filter, request
  counts. Entries are merged per year. A year whose file matches its entry is skipped on rerun.
- Exit codes: 0 ok, 1 request failed for good, 2 usage, 3 verification failed, 130 interrupted.

Live check, 2026-12-17: `--years 2019 --values Exenatide --size 300 --workers 2` fetched 1,119 rows in
4 pages (6 requests: stats, 4 pages, end probe; 6.2 s). The rows are line for line identical, in the same
order, to the Exenatide rows of the original 2019 pull. A rerun printed "up to date" after one stats call.
`--column Gnrc_Nme` (typo) is refused: "the filter matched all 25,401,870 rows".

## `pipeline/pull_geo.py`

`python -I pipeline/pull_geo.py [--years 2019,...] [--out data/raw/geo] [--force] [--known] [--dry-run]`.
URL and expected size come from `dataset-resources` (fallback: the 2026-12-17 values in `KNOWN`, with a
warning). Downloads with `Accept-Encoding: gzip`, retries like the Part D puller, requires decoded size ==
expected size (a mismatch is a retried attempt) and the header columns the build reads (a mismatch is not
retried), writes atomically, skips a file that already has the expected size, logs every attempt to
`pull_requests.csv` and records url, bytes, sha256 in `pull_geo_summary.json`. It imports the HTTP client
from `pull_partd.py` (one tested implementation).

Live check, 2026-12-17: `--dry-run` reports all six years up to date (sizes from dataset-resources);
`--years 2024 --out <tmp>` downloaded 5,232,381 bytes on the wire in 0.5 s, decoded to 14,255,746 bytes,
sha256 identical to `data/raw/geo/geo_2024.csv`.

## Tests: `python -m pytest pipeline/tests -q`

`pipeline/tests/fake_cms.py` is a `ThreadingHTTPServer` on a free local port that serves `stats`, `data`,
`dataset-resources` and files like the real API (gzip on request, Content-Length, the silent 6,500 cap,
conditions on unknown columns ignored, 404 for unknown datasets) and takes scripted faults per endpoint and
offset: `status` (429 + Retry-After, 503, 404), `hang`, `reset` (SO_LINGER 0, a real TCP RST: the client
sees `ConnectionResetError [WinError 10054]` on Windows), `truncate`, `drip`, `garbage`, `short`, `shift`
(unstable ordering), `unfiltered`. It records every hit with offset, size, status and timestamps, and the
peak number of requests in flight.

`test_pull.py` (31 tests): documented filter syntax; Retry-After as seconds and HTTP date; full jitter
bounds; happy path (rows, order, line format, summary, log, request plan); bounded concurrency (peak in
flight 2 to 3 with 3 workers); dry run writes nothing; rerun of a finished year is one stats call until the
data changes; silent cap (size 10,000 on 14,000 rows: 6,500 + 3,500 continuation, no loss); short middle
page; unknown filter column refused before any download; `--max-rows`; 429 + `Retry-After: 1` (retry at
least 1 s later); Retry-After pauses every worker (no request starts 0.25 to 0.95 s after the 429);
Retry-After above the limit stops; 503 twice then 200; hang hits a 0.3 s timeout; connection reset;
truncated body; dripping body hits the attempt deadline; HTML instead of JSON; give up after N attempts
with the URL in the message; 404 not retried; failure then resume (only missing and damaged pages
fetched, stale temp file ignored, resumed file byte identical to a clean pull); crash mid run (CLI in a
subprocess, killed while a request hangs) then resume fetching only the missing pages; merge refuses
wrong counts, a missing part, a repeated key; stats overcount (empty page, never merges); stats
undercount (end probe); unstable paging (repeated row refused); rows outside the filter refused; CLI exit
codes 0, 3 (old file kept), 1, 2.

`test_pull_geo.py` (8 tests): verified atomic download, cut transfer retried, wrong size retried then
refused with the old file kept, a different file refused without retry, dataset-resources down falls back
to the known size, current file skipped (and `--force`), dry run, command line.

## `pipeline/build_data.py` parameters

Light refactor only: the body of `main()` moved into `build(raw="data/raw", out="web/public/data",
years=YEARS) -> meta`; `main()` parses `--raw`, `--out` and a new optional `--years` and calls it;
`sys.stdout.reconfigure` moved from import time into `main()`. No logic changed. Proof: the unmodified
script and the refactored one, run on `data/raw`, produce byte identical `fact`, `hcp`, `npi_hash` and
`geo` parquet files and the same `meta.json` apart from `builtAt`, equal to the committed
`web/public/data` (version `876655ff1a5b`). The build is deterministic.

`pipeline/tests/test_build.py` (11 tests) builds a synthetic raw folder (2023 and 2024; 21 prescribers;
all 14 products; Victoza 2-Pak + 3-Pak and Bydureon + Bydureon Bcise merges; an 11 claim row with suppressed
beneficiary fields; a prescriber who moved and whose city was upper case; nine specialties so the ninth
becomes "Other"; geography rows with pack sizes, a non GLP-1 drug, a suppressed prescriber count and
"Foreign Country"). Expected values come from the raw rows and the SPEC product order, not from the build's
tables. Checks: parquet schemas and types; fact rows, merges, claim floor, sort order, per product claim
sums; latest year attributes, title casing, alias, specialty groups, regions, dense territory ordered ids;
pid = documented Crockford base32 of the salted sha256 (pinned), unique, unchanged when a prescriber is
added, identical bytes on rebuild; no NPI or name in any file (raw bytes and decoded values) and only SPEC
columns; geo totals; meta fields, file sizes and sha256, version formula, coverage, product brands, states,
specialty groups, sources. Refusals: unknown brand, generic outside the class, a cell under 11 claims, pull
summary disagreeing with the rows. Mutation check (by hand): remapping Victoza 2-Pak, changing the salt,
dropping the specialty alias and keeping nine specialty groups each make tests fail.

## `scripts/ci.sh`

`bash scripts/ci.sh` runs typecheck (`npx --no-install tsc --noEmit -p tsconfig.json`), `npx --no-install
vitest run`, `$PYTHON -m pytest pipeline/tests -q` (PYTHON defaults to `python`, else `python3`: on
Windows `python3` is often the Store stub), `npm run build`, then `E2E_NO_BUILD=1 npx --no-install
playwright test` (the config then only starts `vite preview` on the fresh build and never reuses a running
server). It stops at the first failure, always prints a per step summary with durations (bash 5
`EPOCHREALTIME`, falling back to `date +%s`) and exits with the failing step's status. `npx --no-install`
never downloads a tool at run time (`npx --no` misbehaves with npm 10.9).

First run, before the Playwright config existed: typecheck 4.5 s, vitest 90.5 s, pytest 26.0 s, build
4.1 s pass; e2e failed with "No tests found" (exit 1) and the summary and exit status were correct.

## `scripts/deploy.sh`

`bash scripts/deploy.sh [--skip-ci] [--no-push]`: runs `scripts/ci.sh` and refuses to publish if it fails
(`--skip-ci` prints a boxed warning and waits 10 s); `npm run build`; checks `dist/index.html`; adds
`dist/.nojekyll`; copies `dist/.` into `.cache/deploy` (gitignored); `git init -q -b gh-pages`; commits as
`Robin Zhong <robinzhongsh2@gmail.com>` through `GIT_AUTHOR_*`/`GIT_COMMITTER_*` (no git config touched)
with message `Deploy <source sha>[+dirty] (<UTC time>)`, warning when the tree has uncommitted changes;
`git push --force https://github.com/RobOHt/target-drift.git gh-pages:gh-pages` (override with
`DEPLOY_REMOTE`); prints `https://roboht.github.io/target-drift/`. `--no-push` stops after the commit so the
staged site can be inspected before the GitHub repository exists. Not run, as instructed; only `bash -n`.
The wasm and worker are bundled into `dist` by `?url` imports, so the commit is self contained.
First deploy: set Settings > Pages to the `gh-pages` branch.

## Playwright: `playwright.config.ts`, `e2e/smoke.spec.ts`

Chromium only; `testDir: e2e`, `outputDir: test-results`, HTML report in `playwright-report` (both
gitignored); test timeout 180 s, expect 30 s, navigation 60 s; `trace: retain-on-failure`,
`screenshot: only-on-failure`; no retries (a deploy gate should not hide flakiness); 1 worker on CI.
Web server: `npm run build && npm run preview -- --port 4191 --strictPort --bypass-lock`, or only the
preview when `E2E_NO_BUILD=1` (ci.sh). `reuseExistingServer` is on for local `npm run e2e`, off on CI and
under ci.sh, unless ci.sh sets `E2E_REUSE_SERVER=1` after checking that the server on the port returns this
build's `dist/index.html` (vite preview reads `dist` on every request, and the index names the hashed
bundles). `E2E_PORT` moves everything to another port.

Two findings from running it here: (1) another agent had `vite preview` on 4191 (node, PID 29532), so a
strict "never reuse" would have made ci.sh fail with "port already used"; hence the same-build check.
(2) Vite 8's `vite:command-lock` refuses a second preview of the same project while one runs ("Found
another Vite preview process ... Pass --bypass-lock"), so the test server passes `--bypass-lock`.

The smoke test opens `/`, checks the title, and waits up to 120 s for `[data-testid="app-ready"]` (the
Shell, rendered only when boot status is `ready`). It races that wait against any uncaught page error,
failed same origin request or same origin HTTP status >= 400 (favicon excepted), so a broken build fails
at once with the cause; console errors are attached to the report; the time to ready is an annotation.
Results: ready in 7.7 s reusing the 4191 server, 4.4 s with its own server on 4192 (`E2E_PORT=4192`).
Negative check (temporary spec, deleted): serving 404 for `data/fact.parquet` failed in about 5 s with
"HTTP 404 for http://localhost:4192/data/fact.parquet?v=876655ff1a5b" and kept a failure screenshot.
Playwright 1.66.1 needs Chromium build 1260; installed with `npx playwright install chromium`.

## `.github/workflows/ci.yml`

On push (except `gh-pages`) and pull request: ubuntu-latest, 30 min limit, `contents: read`, one run per
ref (older runs cancelled). `actions/checkout@v7`, `actions/setup-node@v7` (Node 22, npm cache),
`actions/setup-python@v7` (3.12), `python -m pip install duckdb==2.0.1 pandas pytest` (PyPI has
`duckdb-2.0.1-cp312-abi3-manylinux_2_27_x86_64` wheels), `npm ci` (the lockfile lists the linux-x64 native
packages: DuckDB node bindings, esbuild, rolldown, lightningcss, TypeScript), `npx playwright install
--with-deps chromium`, `bash scripts/ci.sh`; on failure uploads `test-results/` and `playwright-report/`
(`actions/upload-artifact@v7`, 14 days). Action majors checked against their latest releases on
2026-12-17 (all v7; setup-node v7 still takes `cache: npm`).

## Final verification (2026-12-17)

- `python -m pytest pipeline/tests -q`: 50 passed in about 20 s (test_pull 31, test_pull_geo 8,
  test_build 11). Three copies of the puller suites in parallel (a loaded machine): all passed.
- `npx tsc --noEmit -p tsconfig.json`: exit 0 (an earlier run failed only on other agents' in progress
  `src/engine/engine.ts`, `tests/reasons.test.ts`, `tests/sql.test.ts`; ci.sh stopped there correctly).
- `bash scripts/ci.sh`: all green, exit 0: typecheck 7.6 s, vitest 87.8 s (237 tests), pytest 20.1 s,
  build 4.0 s, e2e 13.7 s (reused the preview on 4191 after checking it serves this build), total 135.3 s.

## Notes for the lead

- `scripts/*.sh` are run with `bash ...` everywhere, so the executable bit is optional; if wanted:
  `git update-index --chmod=+x scripts/ci.sh scripts/deploy.sh` (not run here: it changes the index).
- `scripts/deploy.sh` was not run. First deploy: create `RobOHt/target-drift`, `bash scripts/deploy.sh`
  (or `--no-push` first to inspect `.cache/deploy`), then Settings > Pages: branch `gh-pages`, folder `/`.
- The original `data/raw/partd/pull_summary.json` has no 2019 entry, which is why `build_data.py` adds the
  2019 uuid by hand; left as is (outputs must not change). A pull with `pull_partd.py` merges entries per
  year, so pulling 2019 again would record it.
- `pull_partd.py` logs to `pull_requests.csv`; the original `request_log.csv` (other columns) is left alone,
  and the puller refuses to append to a log whose header differs.
- A default `pull_partd.py` run re-downloads all six years (several minutes) because the original files have
  no fingerprint in the summary; each year file is replaced only after its new pull verifies.
- `pipeline/pull_partd_original.py` is superseded by `pull_partd.py` and can be removed when convenient.
