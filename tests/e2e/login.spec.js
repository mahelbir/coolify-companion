import {expect, test} from '@playwright/test';
import {PASSWORD} from './stack.js';

test.use({storageState: {cookies: [], origins: []}});

async function signIn(page, password) {
  await page.getByLabel('Password').fill(password);
  const [response] = await Promise.all([
    page.waitForResponse(
      response =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/login',
    ),
    page.getByRole('button', {name: 'Log in'}).click(),
  ]);
  return response;
}

test('sends a signed-out visitor to the login and back to the page', async ({
  page,
}) => {
  await page.goto('/updates?size=10');
  await expect(page).toHaveURL(/\/login\?next=%2Fupdates%3Fsize%3D10$/);
  await signIn(page, PASSWORD);
  await expect(page).toHaveURL(/\/updates\?size=10$/);
});

test('refuses a wrong password', async ({page}) => {
  await page.goto('/login');
  const response = await signIn(page, 'wrong-password');
  expect(response.status()).toBe(401);
  await expect(page.getByRole('alert')).toContainText('Wrong password');
});

test('logs out and guards the pages again', async ({page}) => {
  await page.goto('/login');
  await signIn(page, PASSWORD);
  await page.getByRole('button', {name: 'Log out'}).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/firewall');
  await expect(page).toHaveURL(/\/login\?next=%2Ffirewall$/);
});

test('sends an htmx request with an ended session to the login', async ({
  page,
  context,
}) => {
  await page.goto('/login?next=%2Fupdates');
  await signIn(page, PASSWORD);
  await expect(page).toHaveURL(/\/updates$/);
  await context.clearCookies({name: /^companion_session_/});
  await page.locator('#resource-search').pressSequentially('shop');
  await expect(page).toHaveURL(/\/login/);
});
