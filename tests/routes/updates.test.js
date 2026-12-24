import nunjucks from 'nunjucks';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {buildApp} from '../../src/build.js';
import {cookieNames} from '../setup/cookie-names.js';
import {config} from '../../src/config/index.js';
import {configureViewEnvironment} from '../../src/plugins/view.js';
import {ImageOrigin} from '../../src/features/updates/images.js';
import {
  buildUpdateRows,
  UPDATE_FILTERS,
} from '../../src/features/updates/rows.js';
import {docker} from '../../src/lib/docker.js';
import {buildResourceList} from '../../src/lib/resource-list.js';
import {patchSettings, settings} from '../../src/lib/settings.js';

let app;
let csrf;

beforeAll(async () => {
  app = buildApp({logger: false});
  await app.ready();
  const page = await app.inject({url: '/updates'});
  csrf = {
    token: /"x-csrf-token": "([^"]+)"/.exec(page.body)[1],
    cookie: page.cookies.find(item => item.name === cookieNames.csrf).value,
  };
});

afterAll(async () => {
  await app.close();
});

function post(url, payload) {
  return app.inject({
    method: 'POST',
    url,
    payload: new URLSearchParams(payload).toString(),
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-csrf-token': csrf.token,
      'hx-request': 'true',
      'hx-current-url': 'http://local/updates?filter=enabled&page=1',
    },
    cookies: {[cookieNames.csrf]: csrf.cookie},
  });
}

function readToast(response) {
  return JSON.parse(response.headers['hx-trigger']).toast;
}

describe('GET /updates', () => {
  it('renders the page with the list block and search', async () => {
    const response = await app.inject({url: '/updates'});
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('id="resource-search"');
    expect(response.body).toContain('id="resource-list"');
    expect(response.body).toContain('Outdated');
    expect(response.body).toContain('href="/settings"');
  });

  it('renders only the list block for an htmx list request', async () => {
    const response = await app.inject({
      url: '/updates?filter=errors',
      headers: {'hx-request': 'true', 'hx-target': 'div#resource-list'},
    });
    expect(response.statusCode).toBe(200);
    expect(response.body.trimStart()).toMatch(/^<div id="resource-list"/);
    expect(response.body).not.toContain('id="resource-search"');
  });

  it('falls back to defaults for a bad query', async () => {
    const response = await app.inject({url: '/updates?filter=nope&page=-3'});
    expect(response.statusCode).toBe(200);
  });

  it('renders nothing for a row that is not running and refreshes the list', async () => {
    const response = await app.inject({
      url: '/updates/resources/row?key=missing',
    });
    expect(response.statusCode).toBe(200);
    expect(response.body.trim()).toBe('');
    expect(JSON.parse(response.headers['hx-trigger'])).toEqual({
      'updates-refresh': true,
    });
  });
});

describe('list view', () => {
  function renderList() {
    const containers = [
      {
        id: 'c1',
        key: 'p1/web',
        project: 'p1',
        service: 'web',
        name: 'web-p1',
        image: 'ghcr.io/org/web:1',
        imageId: 'sha256:web',
        projectName: 'Main',
        environmentName: 'production',
        resourceName: 'Shop "quoted"',
      },
      {
        id: 'c3',
        key: 'p1/db',
        project: 'p1',
        service: 'db',
        name: 'db-p1',
        image: 'postgres:17',
        imageId: 'sha256:pg',
        projectName: 'Main',
        environmentName: 'production',
        resourceName: 'Shop "quoted"',
      },
      {
        id: 'c2',
        key: 'p2/companion',
        project: 'p2',
        service: 'companion',
        name: 'companion-p2',
        image: 'p2-companion',
        imageId: 'sha256:local',
        projectName: 'Main',
        environmentName: 'production',
        resourceName: 'companion',
      },
    ];
    const rows = buildUpdateRows({
      containers,
      imageOrigins: new Map([
        ['sha256:web', ImageOrigin.REGISTRY],
        ['sha256:pg', ImageOrigin.REGISTRY],
      ]),
      resources: {
        p1: {isEnabled: true, interval: '6h', excludedServices: ['db']},
      },
      records: {
        p1: {
          checkedAt: new Date().toISOString(),
          result: 'error',
          message: 'pull denied',
          tagChecks: [
            {image: 'ghcr.io/org/web:1', result: 'newer', tag: '2'},
            {image: 'postgres:17', result: 'incomparable', tag: ''},
          ],
        },
      },
      links: new Map([['p1', 'https://coolify.example.com/x']]),
      isChecking: key => key === 'p1',
    });
    const list = buildResourceList(
      rows,
      {q: '', filter: 'all', page: 1, size: 50},
      {filters: UPDATE_FILTERS, isEnabled: row => row.isEnabled},
    );
    const env = new nunjucks.Environment(
      new nunjucks.FileSystemLoader(config.viewsPath),
      {autoescape: true},
    );
    configureViewEnvironment(env);
    return env.render('pages/updates/list.njk', {list, listUrl: '/updates'});
  }

  it('renders rows, groups, image choices and locked resources', async () => {
    const html = await renderList();
    expect(html).toContain('name="services" value="web" checked');
    expect(html).toContain('name="services" value="db" aria-label');
    expect(html).toContain('name="shownServices" value="db"');
    expect(html).toContain('web, db');
    expect(html).toContain('Main');
    expect(html).toContain('1/2 enabled');
    expect(html).toContain('Enable all');
    expect(html).toContain('href="https://coolify.example.com/x"');
    expect(html).toContain('Shop &quot;quoted&quot;');
    expect(html).toContain('Built locally');
    expect(html).toContain('hx-trigger="every 2s"');
    expect(html).toContain('Checking…');
    expect(html).toContain('hx-vals="{&quot;key&quot;:&quot;p1&quot;}"');
  });

  it('shows a newer tag of a checked image with a dismiss button', () => {
    const html = renderList();
    expect(html).toContain('2 available');
    expect(html).not.toContain('No similar tags to compare');
    expect(html).toContain('hx-post="/updates/resources/tag-checks/dismiss"');
    expect(html).toContain(
      '{&quot;key&quot;:&quot;p1&quot;,&quot;image&quot;:&quot;ghcr.io/org/web:1&quot;,&quot;result&quot;:&quot;newer&quot;,&quot;tag&quot;:&quot;2&quot;}',
    );
    expect(html).toContain(
      'aria-label="Dismiss 2 available for ghcr.io/org/web:1"',
    );
  });
});

describe('POST /updates', () => {
  it('rejects an invalid interval with an error toast', async () => {
    const response = await post('/updates/resources/interval', {
      key: 'p',
      interval: 'soon',
    });
    expect(response.statusCode).toBe(204);
    expect(readToast(response)).toEqual({
      type: 'error',
      message: 'Must be a duration such as 30m, 12h or 1d',
    });
  });

  it('refuses to enable a resource that is not running', async () => {
    const response = await post('/updates/resources/enabled', {
      key: 'missing',
      isEnabled: 'true',
    });
    expect(response.statusCode).toBe(204);
    expect(readToast(response).type).toBe('error');
  });

  it('refuses to check a resource that is not running', async () => {
    const response = await post('/updates/resources/check', {
      key: 'missing',
    });
    expect(response.statusCode).toBe(204);
    expect(readToast(response).message).toMatch(/not running/);
  });

  it('answers a group toggle with the list block', async () => {
    const response = await post('/updates/groups/enabled', {
      projectName: 'none',
      environmentName: 'none',
      isEnabled: 'true',
    });
    expect(response.statusCode).toBe(200);
    expect(readToast(response).message).toBe(
      'Enabled update checks for 0 resources.',
    );
    expect(response.body).toContain('id="resource-list"');
  });

  it('validates the body', async () => {
    const response = await post('/updates/resources/check', {});
    expect(response.statusCode).toBe(400);
  });

  it('refuses to dismiss a notice of a resource that is not running', async () => {
    const response = await post('/updates/resources/tag-checks/dismiss', {
      key: 'missing',
      image: 'postgres:16',
      result: 'newer',
      tag: '17',
    });
    expect(response.statusCode).toBe(204);
    expect(readToast(response).message).toMatch(/not running/);
  });

  it('dismisses only a newer tag or a tag it cannot compare', async () => {
    const response = await post('/updates/resources/tag-checks/dismiss', {
      key: 'p1',
      image: 'postgres:16',
      result: 'error',
    });
    expect(response.statusCode).toBe(400);
  });
});

describe('POST /updates for running resources', () => {
  const images = ['web', 'db'].map(name => ({
    Id: `sha256:${name}`,
    RepoTags: [`${name}:1`],
    RepoDigests: [`${name}@sha256:1`],
  }));

  function makeDockerContainer(project, service, imageName = service) {
    return {
      Id: `${project}-${service}`,
      Names: [`/${service}-${project}`],
      Image: `${imageName}:1`,
      ImageID: `sha256:${imageName}`,
      State: 'running',
      Labels: {
        'coolify.managed': 'true',
        'coolify.projectName': 'Main',
        'coolify.environmentName': 'production',
        'coolify.resourceName': project,
        'com.docker.compose.project': project,
        'com.docker.compose.service': service,
      },
    };
  }

  async function readResources() {
    return (await settings.get('updates')).resources;
  }

  beforeAll(async () => {
    docker.listContainers = async () => [
      makeDockerContainer('shop', 'web'),
      makeDockerContainer('shop', 'worker', 'web'),
      makeDockerContainer('shop', 'db'),
      makeDockerContainer('blog', 'web'),
    ];
    docker.listImages = async () => images;
    docker.getImage = id => ({
      inspect: async () => images.find(image => image.Id === id),
    });
    await patchSettings({
      updates: {resources: {shop: {isEnabled: true, excludedServices: []}}},
    });
  });

  it('checks the ticked images and leaves out the others', async () => {
    const response = await post('/updates/resources/images', [
      ['key', 'shop'],
      ['shownServices', 'web'],
      ['shownServices', 'worker'],
      ['shownServices', 'db'],
      ['services', 'web,worker'],
    ]);
    expect(response.statusCode).toBe(204);
    expect(JSON.parse(response.headers['hx-trigger'])).toEqual({
      'updates-refresh': true,
    });
    expect((await readResources()).shop.excludedServices).toEqual(['db']);
  });

  it('toggles only the resources the open list shows', async () => {
    const response = await post('/updates/groups/enabled', {
      projectName: 'Main',
      environmentName: 'production',
      isEnabled: 'false',
    });
    expect(readToast(response).message).toBe(
      'Disabled update checks for 1 resource.',
    );
    expect((await readResources()).shop.isEnabled).toBe(false);
  });
});
