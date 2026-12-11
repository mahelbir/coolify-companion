import {describe, expect, it} from 'vitest';
import {
  listRegistryTags,
  toTagListUrl,
} from '../../src/features/updates/registry-tags.js';

const HUB_CHALLENGE =
  'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/redis:pull"';

function encode(text) {
  return Buffer.from(text).toString('base64');
}

function jsonResponse(body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {'content-type': 'application/json', ...headers},
  });
}

function createRegistry(routes) {
  const requests = [];
  const fetch = async (url, {headers = {}} = {}) => {
    const href = String(url);
    requests.push({href, authorization: headers.authorization ?? null});
    const route = routes({href, authorization: headers.authorization ?? null});
    return route ?? new Response('not found', {status: 404});
  };
  return {fetch, requests};
}

function list(fetch, reference, dockerConfig = null) {
  return listRegistryTags(
    {fetch, readDockerConfig: async () => dockerConfig},
    reference,
  );
}

describe('listRegistryTags', () => {
  it('gets a token after a Bearer challenge and follows every page', async () => {
    const registry = createRegistry(({href, authorization}) => {
      if (href.startsWith('https://auth.docker.io/token')) {
        return jsonResponse({token: 'hub-token'});
      }
      if (authorization !== 'Bearer hub-token') {
        return new Response('', {
          status: 401,
          headers: {'www-authenticate': HUB_CHALLENGE},
        });
      }
      if (href.includes('last=7')) {
        return jsonResponse({tags: ['8', 'latest']});
      }
      return jsonResponse(
        {tags: ['6', '7']},
        {link: '</v2/library/redis/tags/list?last=7&n=1000>; rel="next"'},
      );
    });
    expect(await list(registry.fetch, 'redis:7')).toEqual([
      '6',
      '7',
      '8',
      'latest',
    ]);
    const tokenRequest = new URL(
      registry.requests.find(({href}) => href.includes('auth.docker.io')).href,
    );
    expect(tokenRequest.searchParams.get('scope')).toBe(
      'repository:library/redis:pull',
    );
    expect(tokenRequest.searchParams.get('service')).toBe('registry.docker.io');
    expect(registry.requests[0].href).toBe(
      'https://registry-1.docker.io/v2/library/redis/tags/list?n=1000',
    );
  });

  it('asks for the token with the saved login of the registry', async () => {
    const registry = createRegistry(({href, authorization}) => {
      if (href.startsWith('https://ghcr.io/token')) {
        return authorization === `Basic ${encode('octo:secret')}`
          ? jsonResponse({access_token: 'ghcr-token'})
          : new Response('', {status: 403});
      }
      if (authorization === 'Bearer ghcr-token') {
        return jsonResponse({tags: ['v4', 'v5']});
      }
      return new Response('', {
        status: 401,
        headers: {
          'www-authenticate':
            'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:org/app:pull"',
        },
      });
    });
    const dockerConfig = {auths: {'ghcr.io': {auth: encode('octo:secret')}}};
    expect(
      await list(registry.fetch, 'ghcr.io/org/app:v4', dockerConfig),
    ).toEqual(['v4', 'v5']);
  });

  it('sends the saved login to a registry that asks for Basic auth', async () => {
    const registry = createRegistry(({authorization}) =>
      authorization === `Basic ${encode('me:pw')}`
        ? jsonResponse({tags: ['1.0']})
        : new Response('', {
            status: 401,
            headers: {'www-authenticate': 'Basic realm="registry"'},
          }),
    );
    const dockerConfig = {auths: {'reg.example.com': {auth: encode('me:pw')}}};
    expect(
      await list(registry.fetch, 'reg.example.com/app:1.0', dockerConfig),
    ).toEqual(['1.0']);
  });

  it('reads the tags of a registry that needs no login', async () => {
    const registry = createRegistry(() => jsonResponse({tags: ['v2.1']}));
    expect(await list(registry.fetch, 'quay.io/prometheus/prometheus')).toEqual(
      ['v2.1'],
    );
    expect(registry.requests).toHaveLength(1);
  });

  it('never follows a next page on another host', async () => {
    const registry = createRegistry(() =>
      jsonResponse(
        {tags: ['1']},
        {link: '<https://evil.example/v2/app/tags/list?last=1>; rel="next"'},
      ),
    );
    expect(await list(registry.fetch, 'reg.example.com/app:1')).toEqual(['1']);
    expect(registry.requests).toHaveLength(1);
  });

  it('refuses a tag list longer than it reads', async () => {
    const registry = createRegistry(({href}) => {
      const page = Number(new URL(href).searchParams.get('last') ?? 0);
      return jsonResponse(
        {tags: [String(page)]},
        {link: `</v2/app/tags/list?last=${page + 1}>; rel="next"`},
      );
    });
    await expect(list(registry.fetch, 'reg.example.com/app:1')).rejects.toThrow(
      'Could not list tags: the registry has more than 20 pages of tags',
    );
  });

  it('lists a Docker Hub repository under one address whatever its spelling', () => {
    const address =
      'https://registry-1.docker.io/v2/library/nginx/tags/list?n=1000';
    expect(toTagListUrl('nginx:1.25').href).toBe(address);
    expect(toTagListUrl('library/nginx:1.27').href).toBe(address);
    expect(toTagListUrl('index.docker.io/library/nginx:1').href).toBe(address);
  });

  it('explains why the tags could not be read', async () => {
    const denied = createRegistry(
      () =>
        new Response('', {
          status: 401,
          headers: {'www-authenticate': 'Basic realm="registry"'},
        }),
    );
    await expect(list(denied.fetch, 'reg.example.com/app:1')).rejects.toThrow(
      /^Could not list tags: .*login/,
    );
    const missing = createRegistry(() => null);
    await expect(list(missing.fetch, 'ghcr.io/org/gone:1')).rejects.toThrow(
      'Could not list tags: HTTP 404',
    );
    const offline = async () => {
      throw new TypeError('fetch failed', {
        cause: new Error('connect ECONNREFUSED 127.0.0.1:5000'),
      });
    };
    await expect(list(offline, 'localhost:5000/app:1')).rejects.toThrow(
      'Could not list tags: connect ECONNREFUSED 127.0.0.1:5000',
    );
  });
});
