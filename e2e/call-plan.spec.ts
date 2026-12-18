import { expect, type Locator, type Page, test } from '@playwright/test';

// Call plan: rows, segment chips in the link, the keyboard path into the HCP panel and back, a deep link,
// and cards on a phone. Numbers are read from the page, never typed into the test, except the scope.
const READY = '[data-testid="app-ready"]';
const BOOT = 120_000;
const DATA = 60_000;

async function openCallPlan(page: Page, query = 'brand=2&year=2024&state=OH'): Promise<Locator> {
  await page.goto(`/#/call-plan?${query}`);
  await expect(page.locator(READY)).toBeAttached({ timeout: BOOT });
  const table = page.getByTestId('call-plan-table');
  // Rows carry data-row-index once the first page is in (the loading skeleton has none).
  await expect(table.locator('[data-row-index="0"]')).toBeVisible({ timeout: DATA });
  return table;
}

const count = (text: string) => Number(text.replace(/[^\d]/g, ''));

test('ranked rows render with rank, score, reason and claims', async ({ page }) => {
  const table = await openCallPlan(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Trulicity call plan, Ohio, 2024');
  await expect(page.getByTestId('call-plan-total')).toContainText(/[\d,]+ HCPs ranked/);
  await expect(page.getByTestId('rank-explainer')).toContainText('Rank is not the score');

  const rows = table.locator('[role="row"][data-row-index]');
  expect(await rows.count()).toBeGreaterThan(5);
  const first = rows.first();
  await expect(first.locator('[role="gridcell"]').first()).toHaveText('1');
  await expect(first.locator('.tier__score')).toHaveText(/^\d{1,2}\.\d$/);
  await expect(first.locator('.why__title')).not.toBeEmpty();
  await expect(first.locator('.why__text')).not.toBeEmpty();
  await expect(first.locator('svg.sparkline')).toHaveAttribute('aria-label', /Trulicity claims 2019 to 2024: /);

  // Ranks run in order down the page.
  const ranks = (await rows.locator('.cp-rank').allInnerTexts()).slice(0, 8).map(count);
  expect(ranks).toEqual([...ranks].sort((a, b) => a - b));

  const text = await page.locator('main').innerText();
  expect(text).not.toMatch(/NaN|undefined|Infinity|\{[a-zA-Z]+\}/);
});

test('a segment chip filters the plan and lives in the link', async ({ page }) => {
  const table = await openCallPlan(page);
  const chip = page.getByTestId('segment-chip-switch_out');
  const n = count(await chip.locator('.chip__count').innerText());
  expect(n).toBeGreaterThan(0);

  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/[?&]seg=switch_out(&|$)/);
  await expect(page.getByTestId('call-plan-total')).toContainText(`Showing ${n.toLocaleString('en-US')} of`);

  const titles = await table.locator('.why__title').allInnerTexts();
  expect(titles.length).toBeGreaterThan(0);
  for (const t of titles) expect(t).toMatch(/^Switching to /);
  // Ranks are the plan's ranks, not 1, 2, 3 within the filter.
  const ranks = (await table.locator('.cp-rank').allInnerTexts()).map(count);
  expect(ranks.length).toBeGreaterThan(1);
  expect(ranks).toEqual([...ranks].sort((a, b) => a - b));

  // The link alone restores the filter.
  await page.reload();
  await expect(page.locator(READY)).toBeAttached({ timeout: BOOT });
  await expect(page.getByTestId('segment-chip-switch_out')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('call-plan-total')).toContainText(`Showing ${n.toLocaleString('en-US')} of`, { timeout: DATA });

  await page.getByTestId('segment-clear').click();
  await expect(page).not.toHaveURL(/seg=/);
});

test('keyboard: ArrowDown and Enter open the HCP panel, Escape closes it and focus returns', async ({ page }) => {
  const table = await openCallPlan(page);
  const first = table.locator('[role="row"][data-row-index="0"]');
  const second = table.locator('[role="row"][data-row-index="1"]');
  await first.focus();
  await page.keyboard.press('ArrowDown');
  await expect(second).toBeFocused();
  const pid = (await second.locator('code').first().innerText()).trim();

  await page.keyboard.press('Enter');
  const panel = page.getByTestId('hcp-panel');
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/[?&]hcp=\d+/);
  await expect(panel.getByTestId('hcp-header')).toHaveAttribute('data-state', 'ready', { timeout: DATA });
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText(`HCP ${pid}`);
  await expect(panel.getByTestId('hcp-rank-note')).toContainText(/^Ranked 2nd in Ohio with score \d{1,2}\.\d/);
  await expect(panel.getByTestId('hcp-header')).toBeFocused();

  const breakdown = panel.getByTestId('hcp-breakdown');
  await expect(breakdown.locator('tr.factors__row')).toHaveCount(6);
  await expect(breakdown.locator('tfoot')).toContainText(/\d{1,2}\.\d/);
  await expect(panel.getByTestId('hcp-reason')).not.toBeEmpty();
  await expect(panel.getByTestId('hcp-history').locator('svg path').first()).toBeVisible();
  await expect(panel.getByTestId('hcp-sources')).toContainText('under 11 claims');

  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(page).not.toHaveURL(/hcp=/);
  await expect(second).toBeFocused();
});

test('a state deep link opens the plan, the segment and the HCP it names', async ({ page }) => {
  const table = await openCallPlan(page, 'brand=1&year=2024&state=TX&seg=new_writer');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Mounjaro call plan, Texas, 2024');
  await expect(page.getByTestId('segment-chip-new_writer')).toHaveAttribute('aria-pressed', 'true');
  await expect(table.locator('.why__title').first()).toHaveText('New Mounjaro writer');
  await expect(table.locator('.cell-2__sub').first()).toContainText(', TX');

  const row = table.locator('[data-row-index="0"]');
  const pid = (await row.locator('code').first().innerText()).trim();
  await row.click();
  await expect(page).toHaveURL(/[?&]hcp=\d+/);
  const link = page.url();
  expect(link).toContain('state=TX');

  // A fresh load of the copied link: the same scope, filter and HCP.
  await page.goto('about:blank');
  await page.goto(link);
  await expect(page.locator(READY)).toBeAttached({ timeout: BOOT });
  const panel = page.getByTestId('hcp-panel');
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText(`HCP ${pid}`, { timeout: DATA });
  await expect(panel.getByTestId('hcp-rank-note')).toContainText('in Texas');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(page).not.toHaveURL(/hcp=/);
  await expect(page).toHaveURL(/state=TX/);
  await expect(page.getByTestId('segment-chip-new_writer')).toHaveAttribute('aria-pressed', 'true');
});

test('at 390 px the rows are cards and a card opens the panel', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const table = await openCallPlan(page);
  await expect(table.locator('[role="grid"]')).toHaveCount(0);
  const card = table.locator('.dcard[data-row-index="0"]');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Why see this HCP');
  await expect(card.locator('.why__text')).not.toBeEmpty();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await card.click();
  const panel = page.getByTestId('hcp-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('hcp-breakdown')).toBeVisible({ timeout: DATA });
  const box = await panel.boundingBox();
  expect(box?.width ?? 0).toBeLessThanOrEqual(390);
});
