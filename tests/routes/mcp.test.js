import {readFileSync} from 'node:fs';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {z} from 'zod';
import {buildApp} from '../../src/build.js';
import {mcpOperations} from '../../src/features/mcp/operations.js';
import {operations} from '../../src/features/operations.js';
import {settings, state} from '../../src/lib/settings.js';
import {getDataFilePath} from '../../src/lib/storage.js';
import {
  ADDRESS,
  allow,
  answerRequest,
  connect,
  createBrowser,
  createMcpClient,
  ENDPOINT,
  readRpcResult,
  REDIRECT_URI,
} from '../setup/mcp-client.js';

const PASSWORD =
  'q8ZrT3vLm0XbN7kWp2YdH5sJc9GfR1aUe4VtB6nMx0QwE3zKy8PiO2lDg7hS5jCu';
const CLIENT_DOCUMENT_URL = 'https://tool.example/oauth/client.json';

let app;
let loginApp;

beforeAll(async () => {
  app = buildApp({logger: false});
  loginApp = buildApp({logger: false}, {password: PASSWORD});
  await Promise.all([app.ready(), loginApp.ready()]);
});

afterAll(async () => {
  vi.useRealTimers();
  await Promise.all([app.close(), loginApp.close()]);
});

beforeEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await mcpOperations.disable.execute();
  await mcpOperations.enable.execute({address: ADDRESS});
});

function advanceTime(milliseconds) {
  vi.useFakeTimers({now: Date.now() + milliseconds, toFake: ['Date']});
}

function readDataFiles() {
  return ['settings.json', 'state.json'].map(name =>
    readFileSync(getDataFilePath(name), 'utf8'),
  );
}

async function listTools({client, accessToken}) {
  return client.send('tools/list', {}, accessToken);
}

describe('while MCP is off', () => {
  it.each([
    ['POST', '/mcp'],
    ['POST', '/mcp/token'],
    ['POST', '/mcp/register'],
    ['GET', '/connect'],
    ['GET', '/.well-known/oauth-authorization-server'],
    ['GET', '/.well-known/oauth-protected-resource/mcp'],
  ])('answers %s %s as an unknown address', async (method, url) => {
    await mcpOperations.disable.execute();
    for (const target of [app, loginApp]) {
      const response = await target.inject({
        method,
        url,
        ...(method === 'POST' && {payload: {}}),
      });
      const isGuarded = target === loginApp && url === '/connect';
      expect(response.statusCode).toBe(isGuarded ? 302 : 404);
    }
  });
});

describe('an error a tool runs into', () => {
  it('is short text, not a web page', async () => {
    await mcpOperations.disable.execute();
    const off = await app.inject({method: 'POST', url: '/mcp', payload: {}});
    expect(off.json().message).toContain('turn MCP on');

    await mcpOperations.enable.execute({address: ADDRESS});
    const {accessToken} = await connect(app);
    const broken = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      payload: '{broken',
    });
    expect(broken.statusCode).toBe(400);
    expect(broken.json().error).toBe('Bad Request');
  });

  it('hides what went wrong inside', async () => {
    const connection = await connect(app);
    vi.spyOn(state, 'get').mockRejectedValueOnce(new Error('secret path'));
    const response = await listTools(connection);
    expect(response.statusCode).toBe(500);
    expect(response.json().message).toContain('Something went wrong');
  });
});

describe('discovery', () => {
  it('names the saved address in every document, whatever the request says', async () => {
    const headers = {
      host: 'evil.example',
      'x-forwarded-host': 'evil.example',
      'x-forwarded-proto': 'http',
    };
    const [server, resource, rootResource] = await Promise.all(
      [
        '/.well-known/oauth-authorization-server',
        '/.well-known/oauth-protected-resource/mcp',
        '/.well-known/oauth-protected-resource',
      ].map(async url => (await loginApp.inject({url, headers})).json()),
    );
    expect(server).toMatchObject({
      issuer: ADDRESS,
      authorization_endpoint: `${ADDRESS}/connect`,
      token_endpoint: `${ENDPOINT}/token`,
      registration_endpoint: `${ENDPOINT}/register`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    expect(server.scopes_supported).toContain('offline_access');
    expect(JSON.stringify(server)).not.toContain('evil');
    expect(resource).toMatchObject({
      resource: ENDPOINT,
      authorization_servers: [ADDRESS],
    });
    expect(rootResource).toEqual(resource);
  });

  it('answers another well-known address with a 404, not the login', async () => {
    const response = await loginApp.inject('/.well-known/unknown');
    expect(response.statusCode).toBe(404);
  });

  it.each(['GET', 'POST', 'DELETE'])(
    'points a %s without a token to the sign-in',
    async method => {
      const response = await loginApp.inject({
        method,
        url: '/mcp',
        ...(method === 'POST' && {payload: {}}),
      });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toContain(
        `resource_metadata="${ADDRESS}/.well-known/oauth-protected-resource/mcp"`,
      );
    },
  );
});

describe('connecting a tool', () => {
  it('registers it as a tool without a secret, whatever it asks for', async () => {
    const response = await createMcpClient(app).register();
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      token_endpoint_auth_method: 'none',
      redirect_uris: [REDIRECT_URI],
    });
    expect(response.json().client_secret).toBeUndefined();
  });

  it('gives access after the administrator allows it', async () => {
    const connection = await connect(app);
    const response = await listTools(connection);
    expect(response.statusCode).toBe(200);
    expect(readRpcResult(response).tools.length).toBe(operations.length);

    const {details} = await mcpOperations.get.execute();
    expect(details.connections).toMatchObject([
      {clientName: 'Test tool', redirectTarget: '127.0.0.1:41000'},
    ]);
  });

  it('shows who asks and where the access goes', async () => {
    const client = createMcpClient(app);
    const {client_id: clientId} = (
      await client.register({client_name: '<b>Fake</b>'})
    ).json();
    const {page} = await answerRequest(
      createBrowser(app),
      client.createRequest(clientId).url,
      false,
    );
    expect(page.body).toContain('&lt;b&gt;Fake&lt;/b&gt;');
    expect(page.body).not.toContain('<b>Fake</b>');
    expect(page.body).toContain('This computer');
    expect(page.body).toContain('The tool itself');
  });

  it.each([
    ['https://evil.example/cb', 'evil.example'],
    ['microsoft-edge:https://evil.example/cb'],
    ['web+evil://claude.ai/cb'],
    ['web+evil://localhost/cb'],
    ['com.example.app:/cb'],
    ['cursor://anysphere.cursor-mcp/oauth/callback'],
  ])(
    'says that access goes to %s, whatever the tool calls itself',
    async (redirectUri, shown = redirectUri) => {
      const client = createMcpClient(app);
      const {client_id: clientId} = (
        await client.register({
          client_name: 'Claude Code',
          redirect_uris: [redirectUri],
        })
      ).json();
      const {page} = await answerRequest(
        createBrowser(app),
        client.createRequest(clientId, {redirect_uri: redirectUri}).url,
        false,
      );
      expect(page.body).toContain(`<dd class="break-words">${shown}</dd>`);
      expect(page.body).not.toContain('This computer');
    },
  );

  it('shortens a long name and drops characters nobody can see', async () => {
    const client = createMcpClient(app);
    const {client_id: clientId} = (
      await client.register({
        client_name: `\u202EClaude\u200B${'x'.repeat(200)}`,
      })
    ).json();
    const {page} = await answerRequest(
      createBrowser(app),
      client.createRequest(clientId).url,
      false,
    );
    expect(page.body).toContain(`Allow Claude${'x'.repeat(74)}?`);
  });

  it.each(['', 'read', 'openid', 'offline_access', 'mcp offline_access'])(
    'gives access to a tool that asks for the scope "%s"',
    async scope => {
      const connection = await connect(app, {}, {scope});
      expect((await listTools(connection)).statusCode).toBe(200);
    },
  );

  it('lets the same tool connect from two computers', async () => {
    const [desk, laptop] = [await connect(app), await connect(app)];
    expect(desk.clientId).toBe(laptop.clientId);
    const {details} = await mcpOperations.get.execute();
    expect(details.connections.length).toBe(2);

    await mcpOperations.connectionDelete.execute({
      id: details.connections[0].id,
    });
    expect((await listTools(desk)).statusCode).toBe(401);
    expect((await listTools(laptop)).statusCode).toBe(200);
    const renewed = await laptop.client.refresh(laptop);
    expect(renewed.statusCode).toBe(200);
  });

  it('gives nothing when the administrator refuses', async () => {
    const client = createMcpClient(app);
    const {client_id: clientId} = (await client.register()).json();
    const {location} = await answerRequest(
      createBrowser(app),
      client.createRequest(clientId).url,
      false,
    );
    expect(location.href).toContain(REDIRECT_URI);
    expect(location.searchParams.get('error')).toBe('access_denied');
    expect(location.searchParams.get('code')).toBeNull();
  });

  it('asks again on every connection, even in the same browser', async () => {
    const client = createMcpClient(app);
    const {client_id: clientId} = (await client.register()).json();
    const browser = createBrowser(app);
    await answerRequest(browser, client.createRequest(clientId).url, true);
    const again = await browser.open(client.createRequest(clientId).url);
    expect(again.headers.location).toContain('/connect/approve/');
  });

  it('sends the administrator through the login first and comes back', async () => {
    const client = createMcpClient(loginApp);
    const {client_id: clientId} = (await client.register()).json();
    const {url} = client.createRequest(clientId, {state: 's'.repeat(3000)});
    const browser = createBrowser(loginApp);
    const refused = await browser.open(url);
    expect(refused.headers.location).toMatch(/^\/login\?next=/);

    const login = await browser.open(refused.headers.location);
    const [, token] = /name="_csrf" value="([^"]+)"/.exec(login.body);
    const signedIn = await loginApp.inject({
      method: 'POST',
      url: '/login',
      cookies: browser.readCookies('/login'),
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      payload: new URLSearchParams({
        _csrf: token,
        password: PASSWORD,
        next: decodeURIComponent(refused.headers.location.split('next=')[1]),
      }).toString(),
    });
    expect(signedIn.headers.location).toBe(url);
  });

  it('refuses an approval without the CSRF token', async () => {
    const client = createMcpClient(app);
    const {client_id: clientId} = (await client.register()).json();
    const browser = createBrowser(app);
    const started = await browser.open(client.createRequest(clientId).url);
    const {pathname} = new URL(started.headers.location, ADDRESS);
    const response = await app.inject({
      method: 'POST',
      url: pathname,
      cookies: browser.readCookies(pathname),
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      payload: 'isAllowed=true',
    });
    expect(response.statusCode).toBe(403);
  });

  it('explains an approval page whose request is gone', async () => {
    const response = await app.inject('/connect/approve/unknown');
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain('Start again from your tool.');
  });
});

describe('a request that is not safe', () => {
  it.each([
    ['another redirect address', {redirect_uri: 'https://evil.example/cb'}],
    [
      'another path on the same computer',
      {redirect_uri: 'http://127.0.0.1:41000/other'},
    ],
    ['a client id it never gave out', {client_id: 'eyJ9.forged'}],
  ])('shows an error instead of redirecting with %s', async (_, params) => {
    const client = createMcpClient(app);
    const {client_id: clientId} = (await client.register()).json();
    const response = await app.inject(
      client.createRequest(clientId, params).url,
    );
    expect(response.statusCode).toBe(400);
    expect(response.headers.location).toBeUndefined();
    expect(response.body).toContain('The tool could not connect');
  });

  it('refuses a request without PKCE', async () => {
    const client = createMcpClient(app);
    const {client_id: clientId} = (await client.register()).json();
    const response = await app.inject(
      client.createRequest(clientId, {code_challenge: ''}).url,
    );
    expect(response.headers.location).toContain('error=invalid_request');
  });

  it.each([
    'javascript://x/%0aalert(1)',
    'data:text/html,x',
    'http://panel.lan/cb',
  ])('refuses to register %s', async redirectUri => {
    const response = await createMcpClient(app).register({
      redirect_uris: [redirectUri],
    });
    expect(response.statusCode).toBe(400);
  });

  it('accepts another port on the same computer', async () => {
    const client = createMcpClient(app);
    const {client_id: clientId} = (await client.register()).json();
    const response = await app.inject(
      client.createRequest(clientId, {
        redirect_uri: 'http://127.0.0.1:52000/callback',
      }).url,
    );
    expect(response.headers.location).toContain('/connect/approve/');
  });

  it('gives no token for a wrong verifier', async () => {
    const {client, exchange} = await allow(app);
    const response = await client.exchange({
      ...exchange,
      verifier: 'x'.repeat(43),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('invalid_grant');
  });

  it('ends the access that a code gave when the code shows up again', async () => {
    const {client, exchange} = await allow(app);
    const tokens = (await client.exchange(exchange)).json();
    const connection = {client, accessToken: tokens.access_token};
    expect((await listTools(connection)).statusCode).toBe(200);
    expect((await client.exchange(exchange)).json().error).toBe(
      'invalid_grant',
    );
    expect((await listTools(connection)).statusCode).toBe(401);
  });

  it('answers with a plain redirect only, the one way the browser lets through', async () => {
    const connection = await connect(app, {}, {response_mode: 'form_post'});
    expect((await listTools(connection)).statusCode).toBe(200);
    const discovery = await app.inject(
      '/.well-known/oauth-authorization-server',
    );
    expect(discovery.json().response_modes_supported).toEqual(['query']);
  });

  it('shows no inside detail when the sign-in breaks', async () => {
    vi.spyOn(settings, 'get').mockResolvedValue({
      isEnabled: true,
      address: ADDRESS,
    });
    vi.spyOn(state, 'get').mockRejectedValue(new Error('secret path'));
    const response = await app.inject({
      method: 'POST',
      url: '/mcp/token',
      headers: {
        accept: 'text/html',
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: 'grant_type=refresh_token&client_id=x&refresh_token=y',
    });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('secret path');
  });
});

describe('strangers', () => {
  it('leave nothing on the disk, however often they try', async () => {
    const client = createMcpClient(app);
    const before = readDataFiles();
    for (let attempt = 0; attempt < 50; attempt++) {
      const token = `guess-${attempt}`;
      const [call, refresh, registration] = await Promise.all([
        client.send('tools/list', {}, token),
        client.refresh({clientId: 'unknown', refreshToken: token}),
        client.register({client_name: token}),
      ]);
      expect(call.statusCode).toBe(401);
      expect(refresh.statusCode).toBe(401);
      expect(registration.statusCode).toBe(201);
    }
    expect(readDataFiles()).toEqual(before);
  });

  it('cannot make the panel fetch an address of their choice', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const client = createMcpClient(app);
    const responses = await Promise.all([
      client.refresh({clientId: CLIENT_DOCUMENT_URL, refreshToken: 'guess'}),
      client.revoke({clientId: CLIENT_DOCUMENT_URL, token: 'guess'}),
      loginApp.inject(client.createRequest(CLIENT_DOCUMENT_URL).url),
    ]);
    expect(responses.map(({statusCode}) => statusCode)).toEqual([
      400, 400, 302,
    ]);
    expect(responses[2].headers.location).toMatch(/^\/login/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('a tool that publishes who it is', () => {
  function publishClient(clientId, metadata) {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        client_id: clientId,
        client_name: 'Published tool',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        ...metadata,
      }),
    );
  }

  it('has to be allowed again on every connection when it is a website', async () => {
    const clientId = 'https://site.example/client.json';
    const redirectUri = 'https://site.example/callback';
    publishClient(clientId, {
      application_type: 'web',
      redirect_uris: [redirectUri],
    });
    const client = createMcpClient(app);
    const browser = createBrowser(app);
    const params = {redirect_uri: redirectUri};
    await answerRequest(
      browser,
      client.createRequest(clientId, params).url,
      true,
    );
    const again = await browser.open(
      client.createRequest(clientId, params).url,
    );
    expect(again.headers.location).toContain('/connect/approve/');
  });

  it('is shown with the site that names it, and needs that site only to connect', async () => {
    const fetchSpy = publishClient(CLIENT_DOCUMENT_URL, {
      redirect_uris: ['http://127.0.0.1/callback'],
    });
    const client = createMcpClient(app);
    const {url, verifier} = client.createRequest(CLIENT_DOCUMENT_URL);
    const {page, location} = await answerRequest(createBrowser(app), url, true);
    expect(page.body).toContain('Allow Published tool?');
    expect(page.body).toContain('tool.example');
    const {refresh_token: refreshToken} = (
      await client.exchange({
        clientId: CLIENT_DOCUMENT_URL,
        code: location.searchParams.get('code'),
        verifier,
      })
    ).json();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const restarted = buildApp({logger: false});
    const renewed = await createMcpClient(restarted).refresh({
      clientId: CLIENT_DOCUMENT_URL,
      refreshToken,
    });
    expect(renewed.statusCode).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await restarted.close();
  });
});

describe('a connected tool', () => {
  it('sees every operation with its input rules, and nothing else', async () => {
    const {tools} = readRpcResult(await listTools(await connect(app)));
    expect(tools.map(({name}) => name)).toEqual(
      operations.map(({name}) => name),
    );
    for (const [index, operation] of operations.entries()) {
      expect(tools[index]).toMatchObject({
        description: operation.description,
        annotations: {readOnlyHint: operation.isReadOnly},
      });
      expect(tools[index].inputSchema).toEqual(
        z.toJSONSchema(operation.input, {io: 'input'}),
      );
    }
  });

  it('gets the same outcome as the operation itself', async () => {
    const {client, accessToken} = await connect(app);
    async function call(name, input) {
      const {content, isError} = readRpcResult(
        await client.send('tools/call', {name, arguments: input}, accessToken),
      );
      return {isError, outcome: JSON.parse(content[0].text)};
    }
    const saved = await call('settings_token_save', {apiToken: ' 3|new '});
    expect(saved).toEqual({
      isError: false,
      outcome: {
        status: 'success',
        message: 'Token saved.',
        details: {hasToken: true},
      },
    });
    expect(await settings.get('coolify.apiToken')).toBe('3|new');

    const misspelled = await call('settings_token_save', {token: 'x'});
    expect(misspelled.isError).toBe(true);
    expect(misspelled.outcome.status).toBe('invalid');
    expect(misspelled.outcome.message).toBe('Paste a token first.');
  });

  it('renews its access with a new token each time', async () => {
    const {client, clientId, accessToken, refreshToken} = await connect(app);
    advanceTime(3601_000);
    expect((await listTools({client, accessToken})).statusCode).toBe(401);

    const renewed = (await client.refresh({clientId, refreshToken})).json();
    expect(renewed.refresh_token).not.toBe(refreshToken);
    const response = await listTools({
      client,
      accessToken: renewed.access_token,
    });
    expect(response.statusCode).toBe(200);
  });

  it('may repeat a renewal whose answer got lost, for a minute', async () => {
    const {client, clientId, refreshToken} = await connect(app);
    const lost = await client.refresh({clientId, refreshToken});
    expect(lost.statusCode).toBe(200);
    advanceTime(50_000);
    const repeated = await client.refresh({clientId, refreshToken});
    expect(repeated.statusCode).toBe(200);
    for (const {access_token: accessToken} of [lost.json(), repeated.json()]) {
      expect((await listTools({client, accessToken})).statusCode).toBe(200);
    }
  });

  it('may renew from two windows at the same moment', async () => {
    const {client, clientId, refreshToken} = await connect(app);
    const renewals = await Promise.all(
      Array.from({length: 5}, () => client.refresh({clientId, refreshToken})),
    );
    for (const renewal of renewals) {
      expect(renewal.statusCode).toBe(200);
      const {refresh_token: next} = renewal.json();
      expect(
        (await client.refresh({clientId, refreshToken: next})).statusCode,
      ).toBe(200);
    }
  });

  it('loses access when an old renewal token shows up later', async () => {
    const {client, clientId, refreshToken} = await connect(app);
    const renewed = (await client.refresh({clientId, refreshToken})).json();
    advanceTime(61_000);
    const replayed = await client.refresh({clientId, refreshToken});
    expect(replayed.json().error).toBe('invalid_grant');
    const response = await listTools({
      client,
      accessToken: renewed.access_token,
    });
    expect(response.statusCode).toBe(401);
    expect((await mcpOperations.get.execute()).details.connections).toEqual([]);
  });

  it('is forgotten after 90 days without a renewal', async () => {
    const {client, clientId, refreshToken} = await connect(app);
    advanceTime(89 * 86_400_000);
    expect((await mcpOperations.get.execute()).details.connections.length).toBe(
      1,
    );
    advanceTime(2 * 86_400_000);
    expect((await mcpOperations.get.execute()).details.connections).toEqual([]);
    const response = await client.refresh({clientId, refreshToken});
    expect(response.json().error).toBe('invalid_grant');
  });

  it('stays connected when the panel restarts', async () => {
    const {clientId, refreshToken} = await connect(app);
    const restarted = buildApp({logger: false});
    const client = createMcpClient(restarted);
    const renewed = (await client.refresh({clientId, refreshToken})).json();
    const response = await listTools({
      client,
      accessToken: renewed.access_token,
    });
    expect(response.statusCode).toBe(200);
    await restarted.close();
  });

  it('has none of its tokens in the data folder', async () => {
    const {accessToken, refreshToken} = await connect(app);
    const stored = readDataFiles().join('');
    expect(stored).not.toContain(accessToken);
    expect(stored).not.toContain(refreshToken);
  });

  it('can sign itself out', async () => {
    const connection = await connect(app);
    await connection.client.revoke({
      clientId: connection.clientId,
      token: connection.refreshToken,
    });
    expect((await listTools(connection)).statusCode).toBe(401);
    expect(await state.get('mcp.connections')).toEqual({});
  });
});

describe('ending access', () => {
  async function turnOffAndOn() {
    await mcpOperations.disable.execute();
    await mcpOperations.enable.execute({address: ADDRESS});
  }

  it('leaves a slow sign-in alone while MCP stays on', async () => {
    const {client, exchange} = await allow(app);
    const response = await client.exchange(exchange, async () => {});
    expect(response.statusCode).toBe(200);
  });

  it('also ends a sign-in that was allowed but not finished', async () => {
    const {client, exchange} = await allow(app);
    await turnOffAndOn();
    expect((await client.exchange(exchange)).json().error).toBe(
      'invalid_grant',
    );
  });

  it.each([
    ['MCP is turned off', turnOffAndOn],
    [
      'the address changes',
      () =>
        mcpOperations.enable.execute({address: 'https://other.example.com'}),
    ],
  ])('also ends a sign-in that is finishing while %s', async (_, end) => {
    const {client, exchange} = await allow(app);
    const response = await client.exchange(exchange, end);
    expect(response.json().error).toBe('invalid_grant');
    const {details} = await mcpOperations.get.execute();
    expect(details.connections).toEqual([]);
  });

  it('disconnects one tool and leaves the others', async () => {
    const first = await connect(app, {client_name: 'First'});
    const second = await connect(app, {client_name: 'Second'});
    const {details} = await mcpOperations.get.execute();
    const {id} = details.connections.find(
      ({clientName}) => clientName === 'First',
    );
    const outcome = await mcpOperations.connectionDelete.execute({id});
    expect(outcome.message).toBe('First is disconnected.');
    expect((await listTools(first)).statusCode).toBe(401);
    expect(
      (
        await first.client.refresh({
          clientId: first.clientId,
          refreshToken: first.refreshToken,
        })
      ).json().error,
    ).toBe('invalid_grant');
    expect((await listTools(second)).statusCode).toBe(200);
  });

  it('disconnects every tool when MCP is turned off or its address changes', async () => {
    const first = await connect(app);
    await mcpOperations.disable.execute();
    await mcpOperations.enable.execute({address: ADDRESS});
    expect((await listTools(first)).statusCode).toBe(401);

    const second = await connect(app);
    await mcpOperations.enable.execute({address: 'https://other.example.com'});
    await mcpOperations.enable.execute({address: ADDRESS});
    expect((await listTools(second)).statusCode).toBe(401);
  });

  it('keeps the tools when the same address is saved again', async () => {
    const connection = await connect(app);
    await mcpOperations.enable.execute({address: `${ADDRESS}/settings`});
    expect((await listTools(connection)).statusCode).toBe(200);
  });
});
