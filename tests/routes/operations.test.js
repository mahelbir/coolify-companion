import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {z} from 'zod';
import {buildApp} from '../../src/build.js';
import {operations} from '../../src/features/operations.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SESSION_URLS = new Set(['/login', '/logout', '/connect/approve/:uid']);
const NAME_PATTERN = /^(updates|backups|firewall|settings|mcp)(_[a-z]+)+$/;

let app;
const unsafeRoutes = [];
const sessionlessRoutes = [];

beforeAll(async () => {
  app = buildApp({logger: false});
  app.addHook('onRoute', ({method, url, config}) => {
    const methods = [method].flat().filter(name => name !== 'HEAD');
    const isSafe = methods.every(name => SAFE_METHODS.has(name));
    const pathname = url.replace(/\/$/, '');
    if (config?.isSessionless) {
      sessionlessRoutes.push(...methods.map(name => `${name} ${pathname}`));
    } else if (!isSafe && !SESSION_URLS.has(pathname)) {
      unsafeRoutes.push({
        url: pathname,
        operationName: config?.operationName,
      });
    }
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('the operations of the panel', () => {
  it('have one name each, with the page first', () => {
    const names = operations.map(operation => operation.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(name).toMatch(NAME_PATTERN);
    }
  });

  it('are behind every action of the site', () => {
    const names = operations.map(operation => operation.name);
    expect(unsafeRoutes.length).toBeGreaterThan(0);
    expect(
      unsafeRoutes.filter(route => !names.includes(route.operationName)),
    ).toEqual([]);
  });

  it('are reached without a session only through the MCP addresses', () => {
    expect([...new Set(sessionlessRoutes)].sort()).toEqual([
      'DELETE /mcp',
      'GET /.well-known/*',
      'GET /.well-known/oauth-authorization-server',
      'GET /.well-known/oauth-protected-resource',
      'GET /.well-known/oauth-protected-resource/mcp',
      'GET /.well-known/openid-configuration',
      'GET /mcp',
      'GET /mcp/jwks',
      'POST /mcp',
      'POST /mcp/register',
      'POST /mcp/revoke',
      'POST /mcp/token',
    ]);
  });

  it('are all on the site when they change something', () => {
    const boundNames = new Set(unsafeRoutes.map(route => route.operationName));
    expect(
      operations
        .filter(operation => !operation.isReadOnly)
        .map(operation => operation.name)
        .filter(name => !boundNames.has(name)),
    ).toEqual([]);
  });

  it('describe themselves and every input field to a client that is not a form', () => {
    for (const {name, description, input} of operations) {
      expect(description, name).toMatch(/\.$/);
      const {type, properties, additionalProperties} = z.toJSONSchema(input, {
        io: 'input',
      });
      expect(type, name).toBe('object');
      expect(additionalProperties, `${name} takes unknown fields`).toBe(false);
      for (const [field, schema] of Object.entries(properties)) {
        expect(schema.type, `${name}.${field}`).toBeDefined();
      }
    }
  });
});
