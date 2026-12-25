import {createHash, randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {expect, test} from '@playwright/test';
import {PANEL_URL, PASSWORD} from './stack.js';

const TOOL_NAME = 'E2E tool';
const COOLIFY_TOOL_NAME = 'coolify_e2e_tool';

test.describe.configure({mode: 'serial'});

async function startToolCallback() {
  const server = createServer((_, response) =>
    response.end('Back in the tool.'),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    redirectUri: `http://127.0.0.1:${server.address().port}/callback`,
    stop() {
      server.close();
      server.closeAllConnections();
    },
  };
}

async function startSignIn(request, redirectUri) {
  const registration = await request.post('/mcp/register', {
    data: {
      client_name: TOOL_NAME,
      redirect_uris: [redirectUri],
      scope: 'mcp offline_access',
      token_endpoint_auth_method: 'none',
    },
  });
  const {client_id: clientId} = await registration.json();
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'mcp offline_access',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: `${PANEL_URL}/mcp`,
  });
  return {clientId, verifier, url: `/connect?${query}`};
}

async function listTools(request, accessToken) {
  return request.post('/mcp', {
    headers: {
      accept: 'application/json, text/event-stream',
      ...(accessToken && {authorization: `Bearer ${accessToken}`}),
    },
    data: {jsonrpc: '2.0', id: 1, method: 'tools/list', params: {}},
  });
}

test('is off until it is turned on', async ({page, request}) => {
  expect((await listTools(request)).status()).toBe(404);

  await page.goto('/settings');
  const block = page.locator('#mcp');
  await expect(block.getByLabel('Panel address')).toHaveValue(PANEL_URL);
  await block.getByRole('button', {name: 'Turn on'}).click();
  await expect(block.getByText('No tool is connected yet.')).toBeVisible();
  expect((await listTools(request)).status()).toBe(401);
});

test('shows the setup of the picked tool and copies it', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/settings');
  const block = page.locator('#mcp');
  await expect(block.getByRole('tab')).toHaveText([
    'Claude Code',
    'Codex',
    'Antigravity',
    'OpenCode',
    'Other',
  ]);
  await block.getByRole('tab', {name: 'Claude Code'}).focus();
  await page.keyboard.press('ArrowRight');
  await expect(block.getByRole('tab', {name: 'Codex'})).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await block
    .getByRole('tabpanel', {name: 'Codex'})
    .getByRole('button', {name: 'Copy'})
    .click();
  await expect(page.getByText('Copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    `codex mcp add coolify-companion --url ${PANEL_URL}/mcp`,
  );
});

test('connects a tool after a login and an approval, until it is disconnected', async ({
  page,
  browser,
  request,
}) => {
  const callback = await startToolCallback();
  const {clientId, verifier, url} = await startSignIn(
    request,
    callback.redirectUri,
  );

  const visitor = await browser.newContext({
    baseURL: PANEL_URL,
    storageState: {cookies: [], origins: []},
  });
  const approval = await visitor.newPage();
  await approval.goto(url);
  await expect(approval).toHaveURL(/\/login\?next=/);
  await approval.getByLabel('Password').fill(PASSWORD);
  await approval.getByRole('button', {name: 'Log in'}).click();
  await expect(
    approval.getByRole('heading', {name: `Allow ${TOOL_NAME}?`}),
  ).toBeVisible();
  await approval.getByRole('button', {name: 'Allow'}).click();
  await expect(approval.getByText('Back in the tool.')).toBeVisible();
  const code = new URL(approval.url()).searchParams.get('code');
  await visitor.close();
  callback.stop();

  const exchange = await request.post('/mcp/token', {
    form: {
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: callback.redirectUri,
    },
  });
  const {access_token: accessToken} = await exchange.json();
  const tools = await listTools(request, accessToken);
  expect(tools.status()).toBe(200);
  const ownTools = await tools.text();
  expect(ownTools).toContain('updates_check_start');
  expect(ownTools).not.toContain(COOLIFY_TOOL_NAME);

  await page.goto('/settings');
  const coolifySwitch = page.getByLabel("Include Coolify's tools");
  await expect(coolifySwitch).not.toBeChecked();
  await coolifySwitch.check();
  await expect(page.getByText("Coolify's tools are included.")).toBeVisible();
  const allTools = await (await listTools(request, accessToken)).text();
  expect(allTools).toContain('updates_check_start');
  expect(allTools).toContain(COOLIFY_TOOL_NAME);
  await page.reload();
  await expect(coolifySwitch).toBeChecked();
  await coolifySwitch.uncheck();
  await expect(page.getByText("Coolify's tools are left out.")).toBeVisible();
  expect(await (await listTools(request, accessToken)).text()).toBe(ownTools);

  const connection = page.locator('#mcp-connections li');
  await expect(connection).toContainText(TOOL_NAME);
  await connection.getByRole('button', {name: 'Disconnect'}).first().click();
  await page
    .getByRole('dialog', {name: `Disconnect ${TOOL_NAME}?`})
    .getByRole('button', {name: 'Disconnect'})
    .click();
  await expect(page.getByText('No tool is connected yet.')).toBeVisible();
  expect((await listTools(request, accessToken)).status()).toBe(401);
});

for (const [answer, outcome] of [
  ['Allow', 'Access allowed'],
  ['Cancel', 'Access refused'],
]) {
  test(`says "${outcome}" when the tool is an app and the page stays open`, async ({
    page,
    request,
  }) => {
    const {url} = await startSignIn(request, 'companion-e2e://tool/callback');
    await page.goto(url);
    await page.getByRole('button', {name: answer}).click();
    await expect(page.getByRole('heading', {name: outcome})).toBeVisible();
    await expect(page.getByRole('button')).toHaveCount(0);
  });
}

test('turns off again', async ({page, request}) => {
  await page.goto('/settings');
  await page.locator('#mcp').getByRole('button', {name: 'Turn off'}).click();
  await page
    .getByRole('dialog', {name: 'Turn MCP off?'})
    .getByRole('button', {name: 'Turn off'})
    .click();
  await expect(
    page.locator('#mcp').getByRole('button', {name: 'Turn on'}),
  ).toBeVisible();
  expect((await listTools(request)).status()).toBe(404);
});
