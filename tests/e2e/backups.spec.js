import * as path from 'node:path';
import {expect, test} from '@playwright/test';
import {COOLIFY_BACKUPS_PATH} from '../../src/features/backups/layout.js';
import {getVolumePath, listVolumeFiles, readVolumeFileStart} from './stack.js';

const SQLITE_HEADER = 'SQLite format 3';
const STAGING_TIMEOUT_MS = 150000;
const HOST_DATA_VOLUME = 'host-data';
const READY_FOLDER = 'e2e-ready';
const READY_PATH = path.posix.join('/data', READY_FOLDER);

test.describe.configure({mode: 'serial'});

test('saves the ready folder and each source on its own', async ({page}) => {
  await page.goto('/backups');
  const overview = page.locator('#backups-overview');
  const readyFolder = overview.getByRole('textbox', {name: 'Ready folder'});
  const staging = overview.getByRole('checkbox', {
    name: 'Stage Coolify backups',
  });
  const volumeScan = overview.getByRole('checkbox', {
    name: 'Scan Docker volumes',
  });

  await readyFolder.fill(READY_PATH);
  await overview.getByRole('button', {name: 'Save'}).click();
  await expect(page.getByText('Ready folder saved.')).toBeVisible();
  await expect(overview).toContainText(`From ${COOLIFY_BACKUPS_PATH}`);

  for (const source of [staging, volumeScan]) {
    const saved = page.waitForResponse(response =>
      response.url().endsWith('/backups/settings/sources'),
    );
    await source.check();
    expect((await saved).status()).toBe(204);
  }

  await page.reload();
  await expect(readyFolder).toHaveValue(READY_PATH);
  await expect(staging).toBeChecked();
  await expect(volumeScan).toBeChecked();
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
    READY_FOLDER,
    'sqlite',
    getVolumePath('shopdb'),
    'app.db',
  );
  const snapshots = listVolumeFiles(HOST_DATA_VOLUME).filter(
    file => path.posix.dirname(file) === folder,
  );
  expect(snapshots).toHaveLength(1);
  expect(path.posix.basename(snapshots[0])).toMatch(/^\d+-app\.db$/);
  expect(
    readVolumeFileStart(HOST_DATA_VOLUME, snapshots[0], SQLITE_HEADER.length),
  ).toBe(SQLITE_HEADER);
});

test('copies a settled Coolify backup into the ready folder', async () => {
  test.setTimeout(STAGING_TIMEOUT_MS + 10000);
  await expect
    .poll(() => listVolumeFiles(HOST_DATA_VOLUME), {
      timeout: STAGING_TIMEOUT_MS,
    })
    .toContain(
      path.posix.join(
        READY_FOLDER,
        'coolify/databases/shop-db/pg-dump-shop-db.dmp',
      ),
    );
});
