import {expect, test} from '@playwright/test';
import {API_TOKEN, OPEN_PANEL_URL} from './stack.js';

async function saveToken(page, token) {
  const form = page.locator('#token-form');
  await page.locator('#api-token').fill(token);
  await form.getByRole('button', {name: 'Save'}).click();
  await expect(form).toContainText('A token is saved');
}

test('tests the saved token against Coolify', async ({page}) => {
  await page.goto('/settings');
  const form = page.locator('#token-form');
  await saveToken(page, 'wrong-token');
  await form.getByRole('button', {name: 'Test'}).click();
  await expect(page.getByText('Coolify rejected the API token.')).toBeVisible();

  await saveToken(page, API_TOKEN);
  await form.getByRole('button', {name: 'Test'}).click();
  await expect(page.getByText('Coolify accepted the token.')).toBeVisible();
});

test('shows the Coolify address and the login state', async ({page}) => {
  await page.goto('/settings');
  await expect(page.getByText('http://coolify:8080')).toBeVisible();
  await expect(page.getByText('Login is off')).toHaveCount(0);
});

test('keeps the theme the browser picked', async ({page}) => {
  await page.goto('/settings');
  await page.getByRole('radio', {name: 'Light'}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('radio', {name: 'Dark'}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('warns on a panel without a login', async ({browser}) => {
  const context = await browser.newContext({baseURL: OPEN_PANEL_URL});
  const page = await context.newPage();
  await page.goto('/updates');
  await expect(page).toHaveURL(/\/updates$/);
  await page.goto('/settings');
  await expect(page.getByText('Login is off')).toBeVisible();
  await expect(page.getByRole('button', {name: 'Log out'})).toHaveCount(0);
  await context.close();
});
