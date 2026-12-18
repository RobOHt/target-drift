import { expect, type Page, test } from '@playwright/test';

// Ask (SPEC 5): a suggested question gives a full answer card, asking again gives the same answer id, an NBRx
// question is refused with the reason and the closest supported question, a `q` link answers on load, and a
// suggested next step navigates.
const READY = '[data-testid="app-ready"]';

async function open(page: Page, hash: string) {
  await page.goto(`/${hash}`);
  await expect(page.locator(READY)).toBeAttached({ timeout: 120_000 });
}

test('a suggested question, the same id twice, the SQL, and a refusal', async ({ page }) => {
  await open(page, '#/ask?brand=2&year=2024');
  await expect(page.getByTestId('view-ask')).toBeVisible();
  const suggestion = page.getByTestId('suggested-question').first();
  const question = (await suggestion.innerText()).trim();
  await suggestion.click();

  const card = page.getByTestId('answer').first();
  await expect(card).toHaveAttribute('data-kind', 'answer', { timeout: 60_000 });
  await expect(card.getByTestId('answer-question')).toHaveText(question);
  await expect(card.getByTestId('answer-progress')).toContainText(/\(\d+ quer(y|ies), \d+ ms\)/);
  const narrative = card.getByTestId('answer-narrative');
  await expect(narrative).toContainText(/\d/);
  await expect(narrative.locator('strong').first()).toBeVisible();
  expect(await narrative.innerText()).not.toMatch(/\*\*|NaN|undefined/);
  await expect(card.getByTestId('answer-visual')).toBeVisible();
  await expect(card.getByTestId('answer-sources')).toContainText('CMS');
  const id = await card.getAttribute('data-answer-id');
  expect(id).toMatch(/^[0-9a-f]{8}$/);
  await expect(card.getByTestId('answer-id')).toContainText(id!);
  await expect(card.getByTestId('answer-next-step')).toBeVisible();
  await expect(card.getByTestId('answer-followups').getByRole('button')).not.toHaveCount(0);
  await expect(page).toHaveURL(/#\/ask\?.*q=/);

  // The same question again: a second card with the same id, marked as such.
  await suggestion.click();
  await expect(page.getByTestId('answer')).toHaveCount(2);
  const again = page.getByTestId('answer').first();
  await expect(again).toHaveAttribute('data-kind', 'answer', { timeout: 60_000 });
  await expect(again).toHaveAttribute('data-answer-id', id!);
  await expect(again.getByTestId('answer-repeat')).toContainText('Same answer as before');
  await expect(page.getByTestId('answer').nth(1).getByTestId('answer-repeat')).toHaveCount(0);

  // Show SQL lists the statements that ran.
  const sql = again.getByTestId('answer-sql');
  await sql.locator('summary').click();
  await expect(sql.locator('pre').first()).toContainText('SELECT');

  // An NBRx question is refused with the reason and the closest supported question.
  const input = page.getByTestId('ask-input');
  await input.fill('What is the NBRx trend for Trulicity?');
  await input.press('Enter');
  await expect(page.getByTestId('answer')).toHaveCount(3);
  const refusal = page.getByTestId('answer').first();
  await expect(refusal).toHaveAttribute('data-kind', 'refusal', { timeout: 30_000 });
  await expect(refusal.getByTestId('answer-refusal')).toHaveAttribute('data-category', 'new_rx');
  await expect(refusal.getByTestId('refusal-reason')).toContainText('NBRx');
  const alternative = refusal.getByTestId('refusal-alternative');
  const altText = (await alternative.innerText()).trim();
  expect(altText.length).toBeGreaterThan(10);
  await expect(refusal.getByTestId('answer-visual')).toHaveCount(0);

  // The closest question is one click away and gets a real answer.
  await alternative.click();
  await expect(page.getByTestId('answer')).toHaveCount(4);
  const followed = page.getByTestId('answer').first();
  await expect(followed.getByTestId('answer-question')).toHaveText(altText);
  await expect(followed).toHaveAttribute('data-kind', 'answer', { timeout: 60_000 });
});

test('a q link answers on load and its next step opens the call plan', async ({ page }) => {
  await open(page, '#/ask?brand=2&year=2024&q=Which+states+slipped+this+year%2C+and+why%3F');
  const card = page.getByTestId('answer').first();
  await expect(card).toHaveAttribute('data-kind', 'answer', { timeout: 60_000 });
  await expect(card.getByTestId('answer-question')).toHaveText('Which states slipped this year, and why?');
  await expect(card.getByTestId('answer-narrative')).toContainText(/\d/);
  await expect(page.getByTestId('answer')).toHaveCount(1);

  const action = card.getByTestId('next-step-action');
  await expect(action).toBeVisible();
  await expect(action).toHaveAttribute('href', /^#\/call-plan\?brand=2&year=2024&state=[A-Z]{2}$/);
  const href = (await action.getAttribute('href'))!;
  await action.click();
  await expect(page.locator(READY)).toHaveAttribute('data-view', 'call-plan');
  expect(new URL(page.url()).hash).toBe(href);

  // Back returns to the answer without asking again.
  await page.goBack();
  await expect(page.locator(READY)).toHaveAttribute('data-view', 'ask');
  await expect(page.getByTestId('answer')).toHaveCount(1);
});

test('Data & method shows how Ask was evaluated', async ({ page }) => {
  await open(page, '#/data?brand=2&year=2024');
  const evals = page.locator('#dm-evals');
  await expect(evals).toBeVisible();
  // The summary is optional in a build; either the figures or a one line note, never an error.
  await expect(evals.getByTestId('evals').or(evals.getByTestId('evals-missing'))).toBeVisible({ timeout: 30_000 });
  if (await evals.getByTestId('evals').count()) {
    await expect(evals.locator('table').first()).toContainText('Routed right');
  }
});
