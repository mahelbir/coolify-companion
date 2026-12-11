import {expect, test} from '@playwright/test';
import {ADDRESS_LOOKUP_URL} from '../../src/features/firewall/rule-input.js';
import {VENDOR_PREFIX} from '../../src/lib/assets.js';

const OFFICE_SOURCE = '192.168.10.0/24';
const LOOKED_UP_ADDRESS = '203.0.113.7';

function isAddressLookup(url) {
  return url.origin === ADDRESS_LOOKUP_URL;
}

test.describe.configure({mode: 'serial'});

function getRuleRow(page, source) {
  return page.locator('#firewall-rules .data-table-row', {
    has: page.getByTitle(source, {exact: true}),
  });
}

function getRuleNumbers(page) {
  return page.locator('#firewall-rules .data-table-row > span:nth-child(2)');
}

test('lists the UFW rules and locks the SSH rule', async ({page}) => {
  await page.goto('/firewall');
  const rules = page.locator('#firewall-rules');
  await expect(rules).toContainText('Active');
  await expect(getRuleRow(page, '22/tcp')).toContainText('Locked');
  await expect(getRuleRow(page, '22/tcp').getByRole('checkbox')).toBeDisabled();
  await expect(getRuleRow(page, '10.0.0.0/24')).toContainText('office-db');
});

test('keeps the confirm dialogs hidden until Alpine starts', async ({page}) => {
  await page.route(
    url => url.pathname.startsWith(`${VENDOR_PREFIX}/alpine/`),
    route => route.abort(),
  );
  await page.goto('/firewall');
  await expect(getRuleRow(page, '10.0.0.0/24')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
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

test('offers symlinked templates and leaves out the ones others can write', async ({
  page,
}) => {
  await page.goto('/firewall');
  const form = page.locator('form[hx-post="/firewall/rules"]');
  await expect(form.getByRole('button', {name: 'web'})).toBeVisible();
  await expect(form.getByRole('button', {name: 'insecure'})).toHaveCount(0);
  await expect(form).toContainText('Left out insecure');
});

test('fills the source with the address the lookup returns', async ({page}) => {
  await page.route(isAddressLookup, route =>
    route.fulfill({
      body: `${LOOKED_UP_ADDRESS}\n`,
      headers: {'access-control-allow-origin': '*'},
    }),
  );
  await page.goto('/firewall');
  const form = page.locator('form[hx-post="/firewall/rules"]');
  const myIpButton = form.getByRole('button', {name: 'My IP', exact: true});
  await myIpButton.click();
  await expect(form.getByRole('textbox', {name: 'Source'})).toHaveValue(
    LOOKED_UP_ADDRESS,
  );
  await expect(myIpButton).toHaveAttribute('aria-pressed', 'true');
});

test('says so when the address lookup fails', async ({page}) => {
  await page.route(isAddressLookup, route => route.abort());
  await page.goto('/firewall');
  const form = page.locator('form[hx-post="/firewall/rules"]');
  await form.getByRole('button', {name: 'My IP', exact: true}).click();
  await expect(
    page.getByText('Your IP address could not be read.'),
  ).toBeVisible();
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

test('sorts the rules by port and deletes a selection at once', async ({
  page,
}) => {
  await page.goto('/firewall');
  const form = page.locator('form[hx-post="/firewall/rules"]');
  for (const port of ['6379', '443']) {
    await form.getByRole('textbox', {name: 'Port'}).fill(port);
    await form.getByRole('button', {name: 'Add rule'}).click();
    await expect(page.getByText('Rule added').last()).toBeVisible();
  }
  await expect(getRuleNumbers(page)).toHaveText(['1', '4', '2', '3']);

  await page.getByRole('checkbox', {name: 'Select rule 3'}).click();
  await page.getByRole('checkbox', {name: 'Select rule 4'}).click();
  await page.getByRole('button', {name: 'Delete 2 selected'}).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Delete the selected rules?');
  await dialog.getByRole('button', {name: 'Delete'}).click();
  await expect(page.getByText('2 rules deleted.')).toBeVisible();
  await expect(getRuleNumbers(page)).toHaveText(['1', '2']);
});

test('refreshes the rules in place', async ({page}) => {
  await page.goto('/firewall');
  await page.getByRole('button', {name: 'Refresh'}).click();
  await expect(getRuleRow(page, '10.0.0.0/24')).toBeVisible();
  await expect(page.locator('#firewall-rules')).toHaveCount(1);
  await expect(page.getByRole('button', {name: 'Refresh'})).toBeEnabled();
});
