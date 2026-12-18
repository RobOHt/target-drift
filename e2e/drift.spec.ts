import { expect, type Locator, type Page, test } from '@playwright/test';

// Drift: the headline with computed numbers, base year and cut in the link, the curve and stories, a story
// into the HCP panel, the random sample list, and the empty state of a brand with no writers in the base year.
// Expected figures are the engine's checked facts for the shipped data (docs/agents/engine.md, Known facts).
const READY = '[data-testid="app-ready"]';
const BOOT = 120_000;
const DATA = 60_000;

async function openDrift(page: Page, query = 'brand=2&year=2024'): Promise<Locator> {
  await page.goto(`/#/drift?${query}`);
  await expect(page.locator(READY)).toBeAttached({ timeout: BOOT });
  const headline = page.getByTestId('drift-headline');
  await expect(headline).toBeVisible({ timeout: DATA });
  return headline;
}

test('the headline leads with computed numbers, and the tiles agree', async ({ page }) => {
  const headline = await openDrift(page);
  await expect(headline).toHaveText(
    /^Of the 15,708 HCPs on the 2022 Trulicity list \(deciles 6 to 10\), 9,905 \(63%\) are still on it in 2024\. The old list holds \d+% of Trulicity volume in 2024, against \d+% for the list rebuilt in 2024, which has [\d,]+ HCPs the old list misses\.$/,
    { timeout: DATA },
  );
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Trulicity target list, nationwide, 2024');
  await expect(page.getByTestId('kpi-list-size')).toContainText('15,708');
  await expect(page.getByTestId('kpi-kept')).toContainText('9,905');
  await expect(page.getByTestId('kpi-kept')).toContainText('63% of the list');
  const kept = 9905;
  const fell = Number((await page.getByTestId('kpi-fell-out').locator('.kpi__number').innerText()).replace(/,/g, ''));
  const lapsed = Number((await page.getByTestId('kpi-lapsed').locator('.kpi__number').innerText()).replace(/,/g, ''));
  expect(kept + fell + lapsed).toBe(15708);
  // The missing count in the tile is the one in the headline.
  const missing = (await page.getByTestId('kpi-missing').locator('.kpi__number').innerText()).trim();
  await expect(headline).toContainText(`which has ${missing} HCPs`);
  await expect(page.getByTestId('drift-stack')).toContainText('63%');

  const text = await page.locator('main').innerText();
  expect(text).not.toMatch(/NaN|undefined|Infinity|\{[a-zA-Z]+\}/);
});

test('changing the base year and the cut updates the headline and the link', async ({ page }) => {
  const headline = await openDrift(page);
  await expect(headline).toContainText('15,708', { timeout: DATA });

  await page.getByTestId('drift-base-year').selectOption('2023');
  await expect(page).toHaveURL(/[?&]base=2023(&|$)/);
  await expect(headline).toContainText('Of the 18,682 HCPs on the 2023 Trulicity list (deciles 6 to 10), 13,259 (71%)', { timeout: DATA });
  await expect(page.getByTestId('kpi-list-size')).toContainText('18,682');

  await page.getByTestId('drift-cut').selectOption('9');
  await expect(page).toHaveURL(/[?&]cut=9(&|$)/);
  await expect(headline).toContainText('on the 2023 Trulicity list (deciles 9 to 10)', { timeout: DATA });
  await expect(page.getByTestId('kpi-list-size')).toContainText('Deciles 9 to 10 in 2023');

  // Back to the default cut drops it from the link.
  await page.getByTestId('drift-cut').selectOption('6');
  await expect(page).not.toHaveURL(/cut=/);
  await expect(headline).toContainText('18,682', { timeout: DATA });
});

test('the drift curve, where the volume went and both story lists render', async ({ page }) => {
  await openDrift(page);
  const curve = page.getByTestId('drift-curve');
  await expect(curve.locator('svg path').first()).toBeVisible({ timeout: DATA });
  await curve.getByRole('button', { name: 'Table' }).click();
  // One row per base year from 2019 to 2024, the analysis year itself at 100%.
  await expect(curve.locator('tbody tr')).toHaveCount(6);
  await expect(curve.locator('tbody tr').first()).toContainText('100%');

  const went = page.getByTestId('drift-went');
  await expect(went).toContainText('Where the lost volume went');
  await expect(went).toContainText('Mounjaro');
  await expect(went).toContainText(/Trulicity lost [\d,]+ claims while Mounjaro gained [\d,]+/);

  await expect(page.getByTestId('stories-lost').getByTestId('story')).toHaveCount(5);
  await expect(page.getByTestId('stories-missing').getByTestId('story')).toHaveCount(5);
  await expect(page.getByTestId('stories-lost').getByTestId('story').first()).toContainText(/Trulicity fell from [\d,]+ claims in 2022 to/);
  await expect(page.getByTestId('stories-missing').getByTestId('story').first()).toContainText(/and is not on the 2022 list\.$/);
});

test('a story opens the HCP panel; Back closes it and focus returns to the story', async ({ page }) => {
  await openDrift(page);
  const story = page.getByTestId('stories-lost').getByTestId('story').first();
  await expect(story).toBeVisible({ timeout: DATA });
  const pid = (await story.locator('.story__pid').innerText()).trim();
  await story.click();

  const panel = page.getByTestId('hcp-panel');
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/#\/drift\?.*[?&]hcp=\d+/);
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText(`HCP ${pid}`, { timeout: DATA });
  await expect(panel.getByTestId('hcp-breakdown').locator('tr.factors__row')).toHaveCount(6);
  await expect(panel.getByTestId('hcp-history').locator('svg path').first()).toBeVisible();
  await expect(panel.getByTestId('hcp-class')).toBeVisible();
  await expect(panel.getByTestId('hcp-sources')).toContainText('Medicare Part D Prescribers by Provider and Drug, 2019 to 2024');

  await page.goBack();
  await expect(panel).toBeHidden();
  await expect(page).not.toHaveURL(/hcp=/);
  await expect(story).toBeFocused();
});

test('your own list: 500 random HCPs from this data, kept for the tab', async ({ page }) => {
  await openDrift(page);
  await page.getByTestId('drift-mode-upload').check();
  await expect(page).toHaveURL(/[?&]list=upload(&|$)/);
  const panel = page.getByTestId('upload-panel');
  await expect(panel).toContainText('NPIs never leave this browser');
  await expect(page.getByTestId('drift-headline')).toContainText('Match your own list');

  await page.getByTestId('upload-random').click();
  await expect(page.getByTestId('upload-result')).toContainText('500 random HCPs from this data', { timeout: DATA });
  const headline = page.getByTestId('drift-headline');
  await expect(headline).toContainText(/^Of the 500 uploaded HCPs, [\d,]+ \(\d+(\.\d)?%\) are on Trulicity's deciles 6 to 10 list for 2024\./, {
    timeout: DATA,
  });
  await expect(page.getByTestId('kpi-list-size')).toContainText('500');

  // The matched list lives in this tab's sessionStorage, so the link still works after a reload.
  await page.reload();
  await expect(page.locator(READY)).toBeAttached({ timeout: BOOT });
  await expect(page.getByTestId('drift-headline')).toContainText('Of the 500 uploaded HCPs', { timeout: DATA });
  await expect(page.getByTestId('upload-current')).toContainText('500 random HCPs from this data');

  // Pasted text with no valid NPI is reported without dropping the list.
  await page.getByTestId('upload-textarea').fill('not an npi 12345 and 1234567890');
  await page.getByTestId('upload-match').click();
  await expect(page.getByTestId('upload-result')).toContainText('None matched, so the report still shows 500 random HCPs from this data');
  await expect(page.getByTestId('upload-result')).toContainText(/Invalid\s*1/);
});

test('a base year with no writers says so and offers the nearest year that has a list', async ({ page }) => {
  await openDrift(page, 'brand=1&year=2024&base=2021');
  const empty = page.getByTestId('drift-empty');
  await expect(empty).toContainText('No 2021 list for Mounjaro', { timeout: DATA });
  await expect(page.getByTestId('drift-headline')).toHaveText('Mounjaro had no reported writers in 2021, so there is no 2021 list to compare.');
  await page.getByTestId('drift-empty-action').click();
  await expect(page).toHaveURL(/[?&]base=2022(&|$)/);
  await expect(page.getByTestId('drift-headline')).toContainText('on the 2022 Mounjaro list', { timeout: DATA });
  await expect(empty).toHaveCount(0);
});
