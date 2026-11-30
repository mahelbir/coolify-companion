import {expect, test} from '@playwright/test';

const PAGES = Object.freeze(['/updates', '/backups', '/firewall', '/settings']);
const FINGERPRINT = /\?v=[\w-]{12}$/;

for (const pathname of PAGES) {
  test(`${pathname} loads its scripts without errors`, async ({page}) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    const response = await page.goto(pathname);
    expect(response.headers()['cache-control']).toBe('no-store');
    await expect
      .poll(() => page.evaluate(() => Boolean(window.Alpine)))
      .toBe(true);
    expect(await page.evaluate(() => window.htmx.version)).toMatch(/^4\./);
    expect(errors).toEqual([]);
  });
}

test('serves every static file under a content fingerprint', async ({
  page,
  request,
}) => {
  await page.goto('/updates');
  const urls = await page
    .locator('link[href^="/assets/"], script[src^="/assets/"]')
    .evaluateAll(elements =>
      elements.map(
        element => element.getAttribute('href') ?? element.getAttribute('src'),
      ),
    );
  expect(urls.length).toBeGreaterThan(0);
  for (const url of urls) {
    expect(url).toMatch(FINGERPRINT);
    const response = await request.get(url);
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toMatch(/max-age=\d+/);
  }
});
