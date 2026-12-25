import {once} from 'node:events';
import {createServer} from 'node:http';
import {json} from 'node:stream/consumers';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {buildApp} from '../../src/build.js';
import {mcpOperations} from '../../src/features/mcp/operations.js';
import {operations} from '../../src/features/operations.js';
import {docker} from '../../src/lib/docker.js';
import {patchSettings, settings} from '../../src/lib/settings.js';
import {
  ADDRESS,
  connect,
  createBrowser,
  readRpcResult,
} from '../setup/mcp-client.js';

const SAVED_TOKEN = '1|saved';
const MODERN_VERSION = '2026-07-28';
const LIST_TOOL = Object.freeze({
  name: 'list_applications',
  description: 'List applications.',
  inputSchema: {type: 'object', properties: {page: {type: 'integer'}}},
  annotations: {readOnlyHint: true},
  _meta: {'coolify/future': {a: [1]}},
});
const INTRODUCTION = Object.freeze({
  protocolVersion: '2025-06-18',
  capabilities: {
    tools: {listChanged: false},
    prompts: {listChanged: false},
    resources: {listChanged: false},
  },
  serverInfo: {name: 'Coolify', version: '0.3.0'},
  instructions: 'Ask before a destructive action.',
});
const HANDSHAKE = Object.freeze({
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: {name: 'test', version: '1'},
});
const ownNames = operations.map(({name}) => name);

let app;
let coolify;
let tool;
let calls;
let answer;

function answerWith(result) {
  return {body: {jsonrpc: '2.0', id: 1, result}};
}

function answerNormally({method}) {
  return method === 'initialize'
    ? answerWith(INTRODUCTION)
    : answerWith({tools: [LIST_TOOL]});
}

beforeAll(async () => {
  coolify = createServer(async (request, response) => {
    const message = await json(request);
    calls.push({url: request.url, headers: request.headers, message});
    const given = answer(message);
    if (given === null) {
      return;
    }
    const {
      status = 200,
      type = 'application/json',
      body,
      text = JSON.stringify(body),
    } = given;
    response.writeHead(status, {'content-type': type});
    response.end(text);
  });
  coolify.listen(0, '127.0.0.1');
  await once(coolify, 'listening');
  docker.getContainer = () => ({
    inspect: async () => ({
      NetworkSettings: {
        Ports: {'8080/tcp': [{HostPort: String(coolify.address().port)}]},
      },
    }),
  });
  app = buildApp({logger: false});
  await app.ready();
  await mcpOperations.enable.execute({address: ADDRESS});
  tool = await connect(app);
});

afterAll(async () => {
  await app.close();
  coolify.close();
  coolify.closeAllConnections();
});

beforeEach(async () => {
  calls = [];
  answer = answerNormally;
  await patchSettings({coolify: {apiToken: SAVED_TOKEN}});
  await mcpOperations.coolifySave.execute({isIncluded: true});
});

function readRpcMessage(response) {
  const event = /^data: (.*)$/m.exec(response.body);
  return JSON.parse(event ? event[1] : response.body);
}

async function ask(method, params = {}) {
  const response = await tool.client.send(method, params, tool.accessToken);
  return readRpcMessage(response);
}

function findCall(method) {
  return calls.find(({message}) => message.method === method);
}

describe('while Coolify is left out', () => {
  it('is so until someone includes it', async () => {
    const response = await createBrowser(app).open('/settings');
    expect(response.statusCode).toBe(200);
    await settings.set('mcp', {isEnabled: true, address: ADDRESS});
    const {details} = await mcpOperations.get.execute();
    expect(details.isCoolifyIncluded).toBe(false);
  });

  it('shows only the tools of the panel and asks Coolify nothing', async () => {
    await mcpOperations.coolifySave.execute({isIncluded: false});
    const {result} = await ask('tools/list');
    expect(result.tools.map(({name}) => name)).toEqual(ownNames);
    const {error} = await ask('tools/call', {name: LIST_TOOL.name});
    expect(error).toMatchObject({
      code: -32602,
      message: 'Tool list_applications not found',
    });
    const started = await ask('initialize', HANDSHAKE);
    expect(started.result.capabilities).toEqual({tools: {}});
    expect(calls).toEqual([]);
  });
});

describe('the switch in Settings', () => {
  it('includes Coolify and leaves it out again without a new sign-in', async () => {
    const browser = createBrowser(app);
    const page = await browser.open('/settings');
    for (const [form, isIncluded] of [
      [{}, false],
      [{isIncluded: 'true'}, true],
    ]) {
      const saved = await browser.submit('/settings/mcp/coolify', page, form);
      expect(saved.statusCode).toBe(204);
      const {details} = await mcpOperations.get.execute();
      expect(details.isCoolifyIncluded).toBe(isIncluded);
      const {result} = await ask('tools/list');
      expect(result.tools.length).toBe(ownNames.length + Number(isIncluded));
    }
  });
});

describe('while Coolify is included', () => {
  it('shows its tools as it sends them, after the tools of the panel', async () => {
    const {result} = await ask('tools/list');
    expect(result.tools.map(({name}) => name)).toEqual([
      ...ownNames,
      LIST_TOOL.name,
    ]);
    expect(result.tools.at(-1)).toEqual(LIST_TOOL);
  });

  it('keeps a tool of the panel when Coolify has one with the same name', async () => {
    answer = message =>
      message.method === 'tools/list'
        ? answerWith({tools: [{...LIST_TOOL, name: 'settings_get'}]})
        : answerNormally(message);
    const {result} = await ask('tools/list');
    expect(result.tools.map(({name}) => name)).toEqual(ownNames);
    await ask('tools/call', {name: 'settings_get', arguments: {}});
    expect(findCall('tools/call')).toBeUndefined();
  });

  it('passes on every page of its list', async () => {
    answer = message => {
      if (message.method !== 'tools/list') {
        return answerNormally(message);
      }
      return answerWith(
        message.params.cursor === 'second'
          ? {tools: [{...LIST_TOOL, name: 'last_tool'}]}
          : {tools: [LIST_TOOL], nextCursor: 'second'},
      );
    };
    const {result: first} = await ask('tools/list');
    expect(first.nextCursor).toBe('second');
    const {result: second} = await ask('tools/list', {cursor: 'second'});
    expect(second.tools.map(({name}) => name)).toEqual(['last_tool']);
  });

  it.each([
    {content: [{type: 'text', text: '{"data":[]}'}], isError: false},
    {
      content: [{type: 'text', text: 'Missing required permissions: read'}],
      isError: true,
    },
    {content: [], structuredContent: {any: {thing: 1}}, isError: false},
    {content: [], structuredContent: [], isError: null},
    {content: [{type: 'kind_of_next_year', annotations: []}]},
  ])('hands a tool call over and the answer back: %j', async result => {
    answer = message =>
      message.method === 'tools/call'
        ? answerWith(result)
        : answerNormally(message);
    const params = {
      name: 'tool_of_next_year',
      arguments: {a: [1, {b: null}]},
      _meta: {progressToken: 7, 'tool.example/call': 'x'},
    };
    const response = await ask('tools/call', params);
    expect(response.result).toEqual(result);
    const {url, message} = findCall('tools/call');
    expect(url).toBe('/mcp');
    expect(message.params).toEqual(params);
  });

  it('drops the empty note that PHP writes as a list and that would block the answer', async () => {
    const result = {content: [{type: 'text', text: 'done'}], isError: false};
    answer = message =>
      message.method === 'initialize'
        ? answerNormally(message)
        : answerWith({...result, tools: [LIST_TOOL], _meta: []});
    const called = await ask('tools/call', {name: 'x', arguments: {}});
    expect(called.result).toEqual({...result, tools: [LIST_TOOL]});
    const listed = await ask('tools/list');
    expect(listed.result.tools.at(-1)).toEqual(LIST_TOOL);
  });

  it('uses the saved token and keeps the one of the tool to itself', async () => {
    await ask('tools/call', {name: LIST_TOOL.name, arguments: {}});
    for (const {headers} of calls) {
      expect(headers.authorization).toBe(`Bearer ${SAVED_TOKEN}`);
      expect(JSON.stringify(headers)).not.toContain(tool.accessToken);
    }
  });

  it.each([
    'prompts/list',
    'prompts/get',
    'resources/list',
    'resources/templates/list',
    'resources/read',
    'completion/complete',
  ])('hands over %s, which the panel does not know', async method => {
    const result = {prompts: [], messages: [], anything: {method}};
    answer = message =>
      message.method === method ? answerWith(result) : answerNormally(message);
    const params = {name: 'x', uri: 'coolify://overview'};
    expect((await ask(method, params)).result).toMatchObject(result);
    expect(findCall(method).message.params).toEqual(params);
  });

  it('introduces itself with what Coolify offers and asks for', async () => {
    const {result} = await ask('initialize', HANDSHAKE);
    expect(result.serverInfo.name).toBe('coolify-companion');
    expect(result.capabilities).toEqual({
      tools: {},
      prompts: {listChanged: false},
      resources: {listChanged: false},
    });
    expect(result.instructions).toMatch(/^Coolify Companion runs/);
    expect(result.instructions).toMatch(/Ask before a destructive action\.$/);
  });

  it('passes on an error Coolify gives', async () => {
    answer = message =>
      message.method === 'tools/call'
        ? {
            status: 400,
            body: {
              jsonrpc: '2.0',
              id: 1,
              error: {
                code: -32602,
                message: 'Tool [x] not found.',
                data: {a: 1},
              },
            },
          }
        : answerNormally(message);
    const {error} = await ask('tools/call', {name: 'x', arguments: {}});
    expect(error).toEqual({
      code: -32602,
      message: 'Tool [x] not found.',
      data: {a: 1},
    });
  });

  it('reads an answer that comes as a stream', async () => {
    const result = {content: [{type: 'text', text: 'done'}], isError: false};
    const messages = [
      {jsonrpc: '2.0', method: 'notifications/progress', params: {}},
      {jsonrpc: '2.0', id: 1, result},
    ];
    answer = message =>
      message.method === 'tools/call'
        ? {
            type: 'text/event-stream',
            text: messages
              .map(event => `data: ${JSON.stringify(event)}\n\n`)
              .join(''),
          }
        : answerNormally(message);
    const response = await ask('tools/call', {name: 'x', arguments: {}});
    expect(response.result).toEqual(result);
  });

  it('serves a tool that speaks the newer protocol', async () => {
    const result = {content: [{type: 'text', text: 'done'}], isError: false};
    answer = message =>
      message.method === 'tools/call'
        ? answerWith(result)
        : answerNormally(message);
    const response = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${tool.accessToken}`,
        'mcp-protocol-version': MODERN_VERSION,
        'mcp-method': 'tools/call',
        'mcp-name': 'x',
      },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'x',
          arguments: {a: 1},
          _meta: {
            'io.modelcontextprotocol/protocolVersion': MODERN_VERSION,
            'io.modelcontextprotocol/clientInfo': {name: 'new', version: '1'},
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      },
    });
    expect(readRpcResult(response)).toMatchObject(result);
    expect(findCall('tools/call').message.params).toEqual({
      name: 'x',
      arguments: {a: 1},
    });
  });
});

describe('while Coolify does not answer', () => {
  it.each([
    [
      'its MCP server is off',
      () => ({status: 404, body: {message: ''}}),
      'It answered with HTTP 404.',
    ],
    [
      'it refuses the address of the panel',
      () => ({
        status: 403,
        body: {
          success: false,
          message: 'You are not allowed to access the API.',
        },
      }),
      'It answered with HTTP 403: You are not allowed to access the API.',
    ],
    [
      'it sends a web page',
      () => ({status: 502, type: 'text/html', text: '<html>Bad</html>'}),
      'It answered with HTTP 502.',
    ],
  ])(
    'the panel keeps working when %s and says so',
    async (_, respond, reason) => {
      answer = respond;
      const {result: started} = await ask('initialize', HANDSHAKE);
      expect(started.capabilities).toEqual({tools: {}});
      const {result} = await ask('tools/list');
      expect(result.tools.map(({name}) => name)).toEqual(ownNames);
      const own = await ask('tools/call', {name: 'mcp_get', arguments: {}});
      expect(own.result.isError).toBe(false);
      const {error} = await ask('tools/call', {name: 'x', arguments: {}});
      expect(error.message).toBe(
        `Coolify's MCP server is not available. ${reason}`,
      );
    },
  );

  it('names a missing token', async () => {
    await patchSettings({coolify: {apiToken: ''}});
    const {error} = await ask('tools/call', {name: 'x', arguments: {}});
    expect(error.message).toContain('The Coolify API token is not set.');
    expect(findCall('tools/call')).toBeUndefined();
  });

  it('says so when the connection breaks', async () => {
    const send = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new TypeError('secret address'));
    const {error} = await ask('tools/call', {name: 'x', arguments: {}});
    send.mockRestore();
    expect(error.message).toBe(
      "Coolify's MCP server is not available. It did not answer. The request may still have run.",
    );
  });

  it('keeps the tools of the panel fast when Coolify hangs', async () => {
    answer = () => null;
    const startedAt = Date.now();
    const own = await ask('tools/call', {name: 'mcp_get', arguments: {}});
    expect(own.result.isError).toBe(false);
    await ask('ping');
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });

  it.each([
    [401, {error: 'Unauthenticated'}, 'It answered with HTTP 401.'],
    [500, {error: {}}, 'It answered with HTTP 500.'],
    [403, {message: {a: 1}}, 'It answered with HTTP 403.'],
    [200, [], 'It answered with HTTP 200.'],
    [200, {result: ['x']}, 'It answered with HTTP 200.'],
    [200, {result: 'x'}, 'It answered with HTTP 200.'],
    [200, {result: null}, 'It answered with HTTP 200.'],
  ])(
    'names the status of an odd answer: %i %j',
    async (status, body, reason) => {
      answer = () => ({status, body});
      const {error} = await ask('tools/call', {name: 'x', arguments: {}});
      expect(error.message).toBe(
        `Coolify's MCP server is not available. ${reason}`,
      );
    },
  );

  it('leaves the reason in the log', async () => {
    const cause = new TypeError('connect ECONNREFUSED');
    const send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(cause);
    const warn = vi.spyOn(app.log, 'warn');
    await ask('tools/call', {name: 'x', arguments: {}});
    const [{err}, message] = warn.mock.calls[0];
    send.mockRestore();
    warn.mockRestore();
    expect(err.cause).toBe(cause);
    expect(message).toBe('MCP request "tools/call" failed upstream');
  });
});
