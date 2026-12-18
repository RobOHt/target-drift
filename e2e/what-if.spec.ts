import { expect, type Page, test } from '@playwright/test';

// What if (SPEC 3.7): keyboard reweighting keeps the total at 100, the scenario updates, the tier matrix adds up
// to the HCPs in scope, and a change only becomes active after someone approves it in the Approvals drawer.
// Each test gets a fresh browser context, so the active weights start at the defaults.
const READY = '[data-testid="app-ready"]';

async function open(page: Page, hash: string) {
  await page.goto(`/${hash}`);
  await expect(page.locator(READY)).toBeAttached({ timeout: 120_000 });
}

async function matrixSum(page: Page): Promise<number> {
  const cells = await page.locator('[data-testid="whatif-matrix"] td.tiermatrix__cell').allInnerTexts();
  expect(cells).toHaveLength(16);
  return cells.reduce((s, t) => s + Number(t.replace(/,/g, '')), 0);
}

async function weightSum(page: Page): Promise<number> {
  const values = await page
    .locator('[data-testid^="weight-"]')
    .evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-value'))));
  expect(values).toHaveLength(6);
  return values.reduce((a, b) => a + b, 0);
}

test('keyboard reweighting updates tiers, and approval makes it active', async ({ page }) => {
  await open(page, '#/what-if?brand=2&year=2024&state=OH');
  const headline = page.getByTestId('whatif-headline');
  await expect(headline).toBeVisible({ timeout: 60_000 });
  await expect(headline).toHaveAttribute('data-changed', '0');
  const total = Number(await headline.getAttribute('data-total'));
  expect(total).toBeGreaterThan(1000);
  expect(await matrixSum(page)).toBe(total);
  await expect(page.getByTestId('whatif-send')).toBeDisabled();

  // The keyboard moves one slider; the others rescale and the total stays 100.
  const slider = page.getByTestId('slider-switchOpportunity');
  await slider.focus();
  const before = Number(await slider.inputValue());
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue(String(before + 12));
  await expect(page.getByTestId('whatif-total')).toHaveAttribute('data-total', '100');
  expect(await weightSum(page)).toBe(100);
  await expect(page).toHaveURL(new RegExp(`w=\\d+,\\d+,\\d+,\\d+,${before + 12},\\d+`));

  // The scenario reruns: some HCPs change tier, up plus down is the change, the matrix still adds up.
  await expect(page.getByTestId('whatif-updating')).toHaveCount(0, { timeout: 60_000 });
  await expect(headline).not.toHaveAttribute('data-changed', '0');
  const changed = Number(await headline.getAttribute('data-changed'));
  const up = Number(await headline.getAttribute('data-up'));
  const down = Number(await headline.getAttribute('data-down'));
  expect(up + down).toBe(changed);
  await expect(headline).toContainText(`of ${total.toLocaleString('en-US')} HCPs in Ohio change tier`);
  expect(await matrixSum(page)).toBe(total);
  const changes = page.getByTestId('whatif-changes').locator('li').first();
  await expect(changes).toContainText('Competitor volume');
  await expect(changes).toContainText(`${before}%`);
  await expect(changes).toContainText(`${before + 12}%`);
  const mover = page.getByTestId('mover').first();
  await expect(mover).toBeVisible();
  await expect(mover.getByRole('link')).toHaveAttribute('href', /#\/call-plan\?brand=2&year=2024&state=OH&hcp=\d+/);

  // Send for approval: the request is pending and the page says the call plan keeps the active weights.
  await page.getByTestId('whatif-send').click();
  await expect(page.getByTestId('whatif-pending')).toContainText('keeps the active weights');
  await expect(page.getByTestId('whatif-active-note')).toHaveText('Active: the default weights');
  await expect(page.getByTestId('whatif-open-approvals')).toBeFocused();

  // Approve in the drawer.
  await page.getByTestId('whatif-open-approvals').click();
  const drawer = page.getByTestId('approvals');
  await expect(drawer).toBeVisible();
  const request = drawer.getByTestId('approval').first();
  await expect(request).toHaveAttribute('data-status', 'pending');
  await expect(request).toContainText(`${changed.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} HCPs in Ohio change tier`);
  await request.getByRole('button', { name: 'Approve' }).click();
  await expect(request).toHaveAttribute('data-status', 'approved');
  await expect(drawer.locator('.weights__item', { hasText: 'Competitor volume' })).toContainText(`${before + 12}%`);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();

  // The proposal is now the active weighting.
  await expect(page.getByTestId('whatif-active-note')).toContainText('approved');
  await expect(headline).toHaveAttribute('data-changed', '0', { timeout: 60_000 });
  await expect(page.getByTestId('whatif-approval-note')).toContainText('Approved');
  await expect(page.getByTestId('whatif-send')).toBeDisabled();
});

test('presets, reset and a shared link', async ({ page }) => {
  await open(page, '#/what-if?brand=2&year=2024&state=OH&w=10,15,5,20,40,10');
  await expect(page.getByTestId('whatif-headline')).toBeVisible({ timeout: 60_000 });
  // The link sets the proposed weights, which match the Win switchers preset.
  await expect(page.getByTestId('weight-switchOpportunity')).toHaveAttribute('data-value', '40');
  await expect(page.getByTestId('preset-switchers')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('whatif-headline')).not.toHaveAttribute('data-changed', '0', { timeout: 60_000 });

  await page.getByTestId('preset-class-growth').click();
  await expect(page).toHaveURL(/w=10,10,5,25,15,35/);
  await expect(page.getByTestId('weight-classGrowth')).toHaveAttribute('data-value', '35');
  expect(await weightSum(page)).toBe(100);

  await page.getByTestId('whatif-reset').click();
  await expect(page).not.toHaveURL(/w=/);
  await expect(page.getByTestId('preset-default')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('whatif-headline')).toHaveAttribute('data-changed', '0', { timeout: 60_000 });

  // A broken link (weights that do not add up to 100) falls back to the active weights.
  await open(page, '#/what-if?brand=2&year=2024&state=OH&w=50,50,50,0,0,0');
  await expect(page.getByTestId('whatif-headline')).toBeVisible({ timeout: 60_000 });
  await expect(page).not.toHaveURL(/w=/);
  await expect(page.getByTestId('preset-default')).toHaveAttribute('aria-pressed', 'true');
});

test('Data & method runs the backtest with the honest random baseline', async ({ page }) => {
  await open(page, '#/data?brand=2&year=2024');
  await page.getByTestId('backtest-run').click();
  const result = page.getByTestId('backtest-result');
  await expect(result).toBeVisible({ timeout: 90_000 });
  await expect(result).toContainText('by opportunity score held');
  await expect(page.getByTestId('backtest-random-note')).toContainText('came from HCPs outside the 2023 pool');
  await expect(page.getByTestId('backtest-growth').locator('.chart__svg')).toBeVisible();
  await expect(page.getByTestId('backtest-loss')).toBeVisible();
});
