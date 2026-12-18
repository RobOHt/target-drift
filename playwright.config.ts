import { defineConfig, devices } from '@playwright/test';

// End to end tests run in Chromium against the production build served by `vite preview` on port 4191.
// Before the app is ready the browser downloads DuckDB-WASM (about 9 MB) and the Parquet data (about 7 MB)
// and builds tables, so the timeouts are generous.
//   npm run e2e     builds, then previews; reuses a server already on the port (it may serve an older dist)
//   scripts/ci.sh   builds first and sets E2E_NO_BUILD=1, so only the preview is started and a running
//                   server is not reused, unless ci.sh has checked that it serves this very build and set
//                   E2E_REUSE_SERVER=1
//   E2E_PORT=4192   serves and tests on another port, when 4191 is taken
const noBuild = Boolean(process.env.E2E_NO_BUILD);
const reuse = Boolean(process.env.E2E_REUSE_SERVER);
const onCI = Boolean(process.env.CI);
const port = Number(process.env.E2E_PORT ?? 4191);
// Vite 8 refuses a second preview of the same project while one runs (vite:command-lock); the test server
// is short lived and read only, so it bypasses that lock.
const preview = `npm run preview -- --port ${port} --strictPort --bypass-lock`;

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  timeout: 180_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: onCI ? 1 : 2,
  retries: 0,
  forbidOnly: onCI,
  reporter: onCI
    ? [['list'], ['github'], ['html', { open: 'never', outputFolder: 'playwright-report' }]]
    : [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL: `http://localhost:${port}/`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    navigationTimeout: 60_000,
    actionTimeout: 20_000,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: noBuild ? preview : `npm run build && ${preview}`,
    url: `http://localhost:${port}/`,
    reuseExistingServer: reuse || (!onCI && !noBuild),
    timeout: 240_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
