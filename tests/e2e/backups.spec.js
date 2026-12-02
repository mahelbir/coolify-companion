import * as path from 'node:path';
import {expect, test} from '@playwright/test';
import {getVolumePath, listVolumeFiles, readVolumeFileStart} from './stack.js';

const SQLITE_HEADER = 'SQLite format 3';
const STAGING_TIMEOUT_MS = 150000;

test.describe.configure({mode: 'serial'});

test('saves the folders and shows the Coolify field only when staging', async ({
  page,
}) => {
  await page.goto('/backups');
  const form = page.locator('form[hx-post="/backups/settings"]');
  const staging = form.getByRole('checkbox', {name: 'Stage Coolify backups'});
  const coolifyFolder = form.getByRole('textbox', {
    name: 'Coolify backups folder',
  });

  await form
    .getByRole('textbox', {name: 'Ready folder'})
    .fill(path.posix.join(getVolumePath('ready'), 'ready'));
  await staging.check();
  await expect(coolifyFolder).toBeVisible();
  await staging.uncheck();
  await expect(coolifyFolder).toBeHidden();
  await staging.check();
  await coolifyFolder.fill(getVolumePath('coolify-backups'));
  const volumeScan = form.getByRole('checkbox', {name: 'Scan Docker volumes'});
  await expect(volumeScan).not.toBeChecked();
  await volumeScan.check();
  await form.getByRole('button', {name: 'Save'}).click();
  await expect(page.getByText('Backup settings saved.')).toBeVisible();

  await page.reload();
  await expect(staging).toBeChecked();
  await expect(volumeScan).toBeChecked();
  await expect(coolifyFolder).toHaveValue(getVolumePath('coolify-backups'));
});

test('scans the mounts and lists the SQLite database', async ({page}) => {
  await page.goto('/backups?q=shop-db');
  const status = page.locator('#scan-status');
  await status.getByRole('button', {name: 'Scan'}).click();
  await expect(status).toContainText('Finished');
  await expect(page.locator('#resource-list')).toContainText(
    path.posix.join(getVolumePath('shopdb'), 'app.db'),
  );
});

test('takes a snapshot on demand', async ({page}) => {
  await page.goto('/backups?q=shop-db');
  const toggle = page.getByRole('checkbox', {
    name: 'Snapshot shop-db',
    exact: true,
  });
  const row = page.locator('#resource-list form', {has: toggle});
  await toggle.click();
  await expect(toggle).toBeChecked();
  await row.getByRole('button', {name: 'Snapshot now'}).click();
  await expect(row).toContainText('Done');

  const folder = path.posix.join(
    'ready',
    'sqlite',
    getVolumePath('shopdb'),
    'app.db',
  );
  const snapshots = listVolumeFiles('ready').filter(
    file => path.posix.dirname(file) === folder,
  );
  expect(snapshots).toHaveLength(1);
  expect(path.posix.basename(snapshots[0])).toMatch(/^\d+-app\.db$/);
  expect(readVolumeFileStart('ready', snapshots[0], SQLITE_HEADER.length)).toBe(
    SQLITE_HEADER,
  );
});

test('copies a settled Coolify backup into the ready folder', async () => {
  test.setTimeout(STAGING_TIMEOUT_MS + 10000);
  await expect
    .poll(() => listVolumeFiles('ready'), {timeout: STAGING_TIMEOUT_MS})
    .toContain('ready/coolify/databases/shop-db/pg-dump-shop-db.dmp');
});
