import { expect, test } from '@playwright/test';

// Smoke test of the production build: the page loads, DuckDB-WASM starts, the data loads, and the app puts
// data-testid="app-ready" on its root. It fails at once, with the cause, on an uncaught error in the page or
// a failed request to the site itself (a missing wasm, worker, Parquet or meta.json file); otherwise it
// waits up to READY_TIMEOUT for the marker.
const READY = '[data-testid="app-ready"]';
const READY_TIMEOUT = 120_000;

test('the production build loads its data and marks itself ready', async ({ page, baseURL }) => {
  const origin = new URL(baseURL ?? 'http://localhost:4191/').origin;
  const problems: string[] = [];
  const consoleErrors: string[] = [];
  let fail: (reason: Error) => void = () => undefined;
  const broken = new Promise<never>((_, reject) => {
    fail = reject;
  });
  broken.catch(() => undefined); // surfaced by the race below, or by the final check
  const report = (problem: string) => {
    problems.push(problem);
    fail(new Error(problem));
  };

  page.on('pageerror', (error) => report(`uncaught error in the page: ${error.message}`));
  page.on('requestfailed', (request) => {
    if (request.url().startsWith(origin)) {
      report(`request failed: ${request.url()} (${request.failure()?.errorText ?? 'no reason given'})`);
    }
  });
  page.on('response', (response) => {
    const url = response.url();
    if (url.startsWith(origin) && response.status() >= 400 && !url.endsWith('/favicon.ico')) {
      report(`HTTP ${response.status()} for ${url}`);
    }
  });
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  const started = Date.now();
  await page.goto('/');
  await expect(page).toHaveTitle(/Target Drift/);
  await Promise.race([expect(page.locator(READY)).toBeAttached({ timeout: READY_TIMEOUT }), broken]);
  test.info().annotations.push({ type: 'ready after', description: `${Date.now() - started} ms` });
  if (consoleErrors.length > 0) {
    await test.info().attach('console errors', { body: consoleErrors.join('\n'), contentType: 'text/plain' });
  }
  expect(problems).toEqual([]);
});
