import {expect, test} from '@playwright/test';
import {readDeployments, RESOURCES} from './stack.js';

function countResources(resources) {
  return new Set(resources.map(resource => resource.uuid)).size;
}

const TOTAL = countResources(RESOURCES);
const CHECK_TIMEOUT_MS = 45000;

function getToggle(page, label) {
  return page.getByRole('checkbox', {
    name: `Check ${label} for updates`,
    exact: true,
  });
}

function getRow(page, label) {
  return page.locator('.data-table-row', {has: getToggle(page, label)});
}

function getFilter(page, name) {
  return page.getByRole('group', {name: 'Filter'}).getByRole('button', {
    name,
  });
}

test('groups every resource by project and environment', async ({page}) => {
  await page.goto('/updates?size=25');
  await expect(getFilter(page, `All ${TOTAL}`)).toBeVisible();
  const groups = new Set(
    RESOURCES.map(resource => `${resource.project} / ${resource.environment}`),
  );
  for (const group of groups) {
    await expect(
      page.getByRole('button', {name: group, exact: true}),
    ).toBeVisible();
  }
});

test('filters while typing and keeps the search box focused', async ({
  page,
}) => {
  await page.goto('/updates');
  const search = page.locator('#resource-search');
  await search.pressSequentially('metrics');
  const metricsCount = countResources(
    RESOURCES.filter(resource => resource.name.startsWith('metrics')),
  );
  await expect(getFilter(page, `All ${metricsCount}`)).toBeVisible();
  await expect(page).toHaveURL(/[?&]q=metrics(&|$)/);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('metrics');
  await expect(page.locator('#resource-list')).toHaveCount(1);
});

test('pages through the list and restores it on back', async ({page}) => {
  await page.goto('/updates?size=10');
  const list = page.locator('#resource-list');
  await expect(list).toContainText(`1–10 of ${TOTAL}`);
  await page.getByRole('button', {name: 'Next page'}).click();
  await expect(list).toContainText(`11–${TOTAL} of ${TOTAL}`);
  await expect(page).toHaveURL(/[?&]page=2(&|$)/);
  await page.goBack();
  await expect(page.locator('#resource-list')).toContainText(
    `1–10 of ${TOTAL}`,
  );
  await expect(page.locator('#resource-list')).toHaveCount(1);
});

test('changes the page size from its menu', async ({page}) => {
  await page.goto('/updates?size=10');
  await page.getByRole('button', {name: 'Items per page'}).click();
  await page.getByRole('option', {name: '25', exact: true}).click();
  await expect(page).toHaveURL(/[?&]size=25(&|$)/);
  await expect(page.locator('#resource-list')).toContainText(
    `1–${TOTAL} of ${TOTAL}`,
  );
});

test('turns a resource on, sets its interval and turns it off', async ({
  page,
}) => {
  await page.goto('/updates?q=metrics-01');
  await getToggle(page, 'metrics-01').click();
  await expect(getToggle(page, 'metrics-01')).toBeChecked();
  await expect(getFilter(page, 'Enabled 1')).toBeVisible();

  const interval = page.getByRole('textbox', {
    name: 'Check interval for metrics-01',
  });
  await interval.fill('2h');
  await interval.blur();
  await expect(page.getByText('Checks every 2h.')).toBeVisible();

  await getToggle(page, 'metrics-01').click();
  await expect(getToggle(page, 'metrics-01')).not.toBeChecked();
  await expect(getFilter(page, 'Enabled 0')).toBeVisible();
});

test('redeploys a resource when its tag has a newer image', async ({page}) => {
  const resource = RESOURCES.find(item => item.name === 'storefront');
  await page.goto('/updates?q=storefront');
  const row = getRow(page, 'storefront');
  await row.getByRole('button', {name: 'Check now'}).click();
  await expect(row).toContainText('Deploy queued', {timeout: CHECK_TIMEOUT_MS});
  expect(await readDeployments()).toContain(resource.uuid);
});

test('keeps a resource whose tag has not moved', async ({page}) => {
  await page.goto('/updates?q=shop-db');
  const row = getRow(page, 'shop-db');
  await row.getByRole('button', {name: 'Check now'}).click();
  await expect(row).toContainText('Up to date', {timeout: CHECK_TIMEOUT_MS});
  await expect(row).toContainText('Could not list tags');
});

test('dismisses the notice of a tag it cannot compare', async ({page}) => {
  await page.goto('/updates?q=storefront');
  const row = getRow(page, 'storefront');
  const notice = row.getByText("Can't check for new versions");
  await row.getByRole('button', {name: 'Check now'}).click();
  await expect(notice).toBeVisible({timeout: CHECK_TIMEOUT_MS});
  await row
    .getByRole('button', {name: /^Dismiss Can't check for new versions/})
    .click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(getRow(page, 'storefront')).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test('locks a resource whose image was built on the server', async ({page}) => {
  await page.goto('/updates?q=blog-builder');
  await expect(getToggle(page, 'blog-builder')).toBeDisabled();
  await expect(getRow(page, 'blog-builder')).toContainText('Built locally');
});
