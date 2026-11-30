import {expect, test} from '@playwright/test';

const OFFICE_SOURCE = '192.168.10.0/24';

test.describe.configure({mode: 'serial'});

function getRuleRow(page, source) {
  return page.locator('#firewall-rules .data-table-row', {
    has: page.getByTitle(source, {exact: true}),
  });
}

test('lists the UFW rules and locks the SSH rule', async ({page}) => {
  await page.goto('/firewall');
  const rules = page.locator('#firewall-rules');
  await expect(rules).toContainText('Active');
  await expect(getRuleRow(page, '22/tcp')).toContainText('Locked');
  await expect(getRuleRow(page, '10.0.0.0/24')).toContainText('office-db');
});

test('adds a rule from a template and clears the form', async ({page}) => {
  await page.goto('/firewall');
  const form = page.locator('form[hx-post="/firewall/rules"]');
  await form.getByRole('button', {name: 'postgres'}).click();
  await expect(form.getByRole('textbox', {name: 'Port'})).toHaveValue('5432');
  await expect(form.getByRole('textbox', {name: 'Source'})).toBeFocused();

  await form.getByRole('textbox', {name: 'Source'}).fill(OFFICE_SOURCE);
  await form.getByRole('button', {name: 'Add rule'}).click();
  await expect(page.getByText('Rule added')).toBeVisible();
  await expect(getRuleRow(page, OFFICE_SOURCE)).toContainText('postgres');
  await expect(form.getByRole('textbox', {name: 'Port'})).toHaveValue('');
  await expect(form.getByRole('textbox', {name: 'Source'})).toHaveValue('');
});

test('keeps the form when UFW input is invalid', async ({page}) => {
  await page.goto('/firewall');
  const form = page.locator('form[hx-post="/firewall/rules"]');
  await form.getByRole('textbox', {name: 'Port'}).fill('99999');
  await form.getByRole('textbox', {name: 'Comment'}).fill('bad port');
  await form.getByRole('button', {name: 'Add rule'}).click();
  await expect(page.getByText('Enter a port, a range like')).toBeVisible();
  await expect(form.getByRole('textbox', {name: 'Port'})).toHaveValue('99999');
  await expect(form.getByRole('textbox', {name: 'Comment'})).toHaveValue(
    'bad port',
  );
});

test('deletes a rule after confirming', async ({page}) => {
  await page.goto('/firewall');
  await getRuleRow(page, OFFICE_SOURCE)
    .getByRole('button', {name: 'Delete'})
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Delete rule 3?');
  await dialog.getByRole('button', {name: 'Delete'}).click();
  await expect(page.getByText('Rule 3 deleted.')).toBeVisible();
  await expect(getRuleRow(page, OFFICE_SOURCE)).toHaveCount(0);
});

test('refreshes the rules in place', async ({page}) => {
  await page.goto('/firewall');
  await page.getByRole('button', {name: 'Refresh'}).click();
  await expect(getRuleRow(page, '10.0.0.0/24')).toBeVisible();
  await expect(page.locator('#firewall-rules')).toHaveCount(1);
  await expect(page.getByRole('button', {name: 'Refresh'})).toBeEnabled();
});
