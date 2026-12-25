import {createHash, randomBytes} from 'node:crypto';
import {Readable} from 'node:stream';

export const ADDRESS = 'https://panel.example.com';
export const ENDPOINT = `${ADDRESS}/mcp`;
export const REDIRECT_URI = 'http://127.0.0.1:41000/callback';

function toPath(url) {
  const {pathname, search} = new URL(url, ADDRESS);
  return `${pathname}${search}`;
}

export function createBrowser(app) {
  const jar = new Map();

  function readCookies(url) {
    const {pathname} = new URL(url, ADDRESS);
    return Object.fromEntries(
      [...jar.values()]
        .filter(
          ({path = '/'}) =>
            pathname === path ||
            pathname.startsWith(path.endsWith('/') ? path : `${path}/`),
        )
        .map(({name, value}) => [name, value]),
    );
  }

  async function send(options) {
    const response = await app.inject({
      ...options,
      cookies: readCookies(options.url),
    });
    for (const cookie of response.cookies) {
      const cookieKey = `${cookie.name} ${cookie.path}`;
      if (cookie.value === '') {
        jar.delete(cookieKey);
      } else {
        jar.set(cookieKey, cookie);
      }
    }
    return response;
  }

  return {
    readCookies,
    open: url => send({url: toPath(url)}),
    submit(url, page, form) {
      const token = /"x-csrf-token": "([^"]+)"/.exec(page.body)[1];
      return send({
        method: 'POST',
        url: toPath(url),
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'hx-request': 'true',
          'x-csrf-token': token,
        },
        payload: new URLSearchParams(form).toString(),
      });
    },
  };
}

export function createMcpClient(app) {
  let messageId = 0;

  async function register(metadata = {}) {
    return app.inject({
      method: 'POST',
      url: '/mcp/register',
      payload: {
        client_name: 'Test tool',
        redirect_uris: [REDIRECT_URI],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_post',
        application_type: 'web',
        scope: 'mcp offline_access anything',
        ...metadata,
      },
    });
  }

  function createRequest(clientId, params = {}) {
    const verifier = randomBytes(32).toString('base64url');
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: 'mcp offline_access',
      state: 'state-1',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource: ENDPOINT,
      ...params,
    });
    return {verifier, url: `/connect?${query}`};
  }

  function requestToken(form, whileSending) {
    const body = new URLSearchParams(form).toString();
    return app.inject({
      method: 'POST',
      url: '/mcp/token',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'content-length': String(Buffer.byteLength(body)),
      },
      payload: whileSending
        ? Readable.from(
            (async function* sendSlowly() {
              yield Buffer.from(body.slice(0, 10));
              await whileSending();
              yield Buffer.from(body.slice(10));
            })(),
            {objectMode: false},
          )
        : body,
    });
  }

  return {
    register,
    createRequest,

    exchange: (
      {clientId, code, verifier, redirectUri = REDIRECT_URI},
      whileSending,
    ) =>
      requestToken(
        {
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
          resource: ENDPOINT,
        },
        whileSending,
      ),

    refresh: ({clientId, refreshToken}) =>
      requestToken({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken,
        resource: ENDPOINT,
      }),

    revoke: ({clientId, token}) =>
      app.inject({
        method: 'POST',
        url: '/mcp/revoke',
        headers: {'content-type': 'application/x-www-form-urlencoded'},
        payload: new URLSearchParams({client_id: clientId, token}).toString(),
      }),

    send: (method, params, accessToken) =>
      app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
          ...(accessToken && {authorization: `Bearer ${accessToken}`}),
        },
        payload: {jsonrpc: '2.0', id: ++messageId, method, params},
      }),
  };
}

export async function answerRequest(browser, requestUrl, isAllowed) {
  const started = await browser.open(requestUrl);
  const page = await browser.open(started.headers.location);
  const answered = await browser.submit(started.headers.location, page, {
    isAllowed: String(isAllowed),
  });
  const [, nextUrl] = /data-next-url="([^"]+)"/.exec(answered.body);
  const finished = await browser.open(nextUrl);
  return {page, answered, location: new URL(finished.headers.location)};
}

export async function allow(app, metadata, params) {
  const client = createMcpClient(app);
  const {client_id: clientId} = (await client.register(metadata)).json();
  const {url, verifier} = client.createRequest(clientId, params);
  const {location} = await answerRequest(createBrowser(app), url, true);
  return {
    client,
    clientId,
    exchange: {
      clientId,
      code: location.searchParams.get('code'),
      verifier,
    },
  };
}

export async function connect(app, metadata, params) {
  const {client, clientId, exchange} = await allow(app, metadata, params);
  const tokens = (await client.exchange(exchange)).json();
  return {
    client,
    clientId,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
  };
}

export function readRpcResult(response) {
  const event = /^data: (.*)$/m.exec(response.body);
  return JSON.parse(event ? event[1] : response.body).result;
}
