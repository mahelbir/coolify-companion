import {expect, test as setup} from '@playwright/test';
import {API_TOKEN, PASSWORD, SESSION_FILE} from './stack.js';

setup('signs in and saves the Coolify token', async ({page}) => {
  await page.goto('/settings');
  await expect(page).toHaveURL(/\/login\?next=%2Fsettings$/);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', {name: 'Log in'}).click();
  await expect(page).toHaveURL(/\/settings$/);

  await page.locator('#api-token').fill(API_TOKEN);
  await page.locator('#token-form').getByRole('button', {name: 'Save'}).click();
  await expect(page.getByText('Token saved.')).toBeVisible();
  await page.context().storageState({path: SESSION_FILE});
});
