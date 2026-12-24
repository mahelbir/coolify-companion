import * as path from 'node:path';
import AutoLoad from '@fastify/autoload';
import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import {afterEach, describe, expect, it} from 'vitest';
import {cookieNames} from '../setup/cookie-names.js';
import {config} from '../../src/config/index.js';
import {createFirewallOperations} from '../../src/features/firewall/operations.js';
import {ADDRESS_LOOKUP_URL} from '../../src/features/firewall/rule-input.js';
import {createFirewallService} from '../../src/features/firewall/service.js';
import firewallRoutes from '../../src/routes/firewall/index.js';

const CONTAINER = {
  Id: 'ufw1',
  Image: 'mahelbir/ufw-manager:latest',
  State: 'running',
  Names: ['/ufw-manager'],
};

const RULES = [
  '[ 1] 22/tcp                     ALLOW IN    Anywhere',
  '[ 2] 5432/tcp                   ALLOW FWD   10.0.0.0/24                # office-db',
];

function createFakeHost({
  containers = [CONTAINER],
  isDockerDown = false,
  labels = {},
  trustedTemplatePaths = [],
} = {}) {
  const host = {rules: [...RULES], calls: []};
  host.service = createFirewallService({
    listContainers: async () => {
      if (isDockerDown) {
        throw new Error('connect ENOENT /var/run/docker.sock');
      }
      return containers;
    },
    inspectContainer: async () => ({Config: {Env: [], Labels: labels}}),
    exec: async (id, argv) => {
      host.calls.push(argv);
      if (argv[0] === 'sh') {
        return {
          exitCode: 0,
          stdout: trustedTemplatePaths.join('\n'),
          stderr: '',
        };
      }
      if (argv[0] === 'find') {
        return {
          exitCode: 0,
          stdout: '/usr/local/share/ufw-manager/templates/default/pg.tpl\n',
          stderr: '',
        };
      }
      if (argv[0] === 'cat') {
        return {exitCode: 0, stdout: 'allow:5432:$1:tcp\n', stderr: ''};
      }
      if (argv[1] === 'list') {
        return {
          exitCode: 0,
          stdout: `Status: active\n\n${host.rules.join('\n')}\n`,
          stderr: '',
        };
      }
      if (argv[2] === 'delete') {
        host.rules.splice(Number(argv[3]) - 1, 1);
        return {exitCode: 0, stdout: 'Rule deleted\n', stderr: ''};
      }
      host.rules.push(
        `[ ${host.rules.length + 1}] ${argv.at(-1)}/tcp ALLOW FWD Anywhere`,
      );
      return {exitCode: 0, stdout: 'Rule added\n', stderr: ''};
    },
    readHostFile: async () => 'Port 22\n',
    expandHostGlob: async () => [],
  });
  return host;
}

let app;

async function startApp(host) {
  app = Fastify({logger: false, routerOptions: {ignoreTrailingSlash: true}});
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(AutoLoad, {dir: path.join(config.srcPath, 'plugins')});
  await app.register(firewallRoutes, {
    prefix: '/firewall',
    firewallOperations: createFirewallOperations(host.service),
  });
  await app.ready();
  return app;
}

async function postForm(url, payload) {
  const page = await app.inject({url: '/firewall'});
  const token = /"x-csrf-token": "([^"]+)"/.exec(page.body)[1];
  const cookie = page.cookies.find(item => item.name === cookieNames.csrf);
  return app.inject({
    method: 'POST',
    url,
    payload: new URLSearchParams(payload).toString(),
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-csrf-token': token,
      'hx-request': 'true',
      'hx-target': 'div#firewall-rules',
    },
    cookies: {[cookieNames.csrf]: cookie.value},
  });
}

function toastOf(response) {
  return JSON.parse(response.headers['hx-trigger']).toast;
}

afterEach(async () => {
  await app?.close();
  app = null;
});

describe('firewall page', () => {
  it('leaves out the templates ufw-manager refuses and says how to fix them', async () => {
    await startApp(
      createFakeHost({
        labels: {'org.opencontainers.image.version': '3.0.0'},
      }),
    );
    const response = await app.inject({url: '/firewall'});
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('data-template=');
    expect(response.body).toContain('Left out pg');
    expect(response.body).toContain(
      'chown -R root:root templates &amp;&amp; chmod -R go-w templates',
    );
  });

  it('lists rules, locks SSH and shows templates', async () => {
    await startApp(createFakeHost());
    const response = await app.inject({url: '/firewall'});
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('office-db');
    expect(response.body).toContain('Locked');
    expect(response.body).toMatch(
      /name="" value="true" disabled aria-label="Rule 1 covers SSH and cannot be selected"/,
    );
    expect(response.body).toContain('Active');
    expect(response.body).toContain('data-template=');
    expect(response.body).toContain('@click="source = &quot;::/0&quot;"');
    expect(response.body).toContain('@click="source = &quot;0.0.0.0/0&quot;"');
    expect(
      response.body.match(/hx-post="\/firewall\/rules\/delete"/g),
    ).toHaveLength(1);
  });

  it('offers a Me shortcut that looks up the address the CSP allows', async () => {
    await startApp(createFakeHost());
    const response = await app.inject({url: '/firewall'});
    expect(response.body).toContain('@click="lookUpAddress()"');
    expect(response.body).toContain(`fetch(&quot;${ADDRESS_LOOKUP_URL}&quot;`);
    expect(response.headers['content-security-policy']).toContain(
      `connect-src 'self' ${ADDRESS_LOOKUP_URL};`,
    );
  });

  it('marks the IPv6 copy of a rule', async () => {
    const host = createFakeHost();
    host.rules.push(
      '[ 3] 5432/tcp (v6)              ALLOW FWD   Anywhere (v6)',
    );
    await startApp(host);
    const response = await app.inject({url: '/firewall'});
    expect(response.body.match(/>IPv6<\/span>/g)).toHaveLength(1);
  });

  it('renders only the rules block for its htmx target', async () => {
    await startApp(createFakeHost());
    const response = await app.inject({
      url: '/firewall',
      headers: {'hx-request': 'true', 'hx-target': 'div#firewall-rules'},
    });
    expect(response.body.trimStart()).toMatch(/^<div id="firewall-rules">/);
    expect(response.body).not.toContain('Add rule');
  });

  it('explains how to install ufw-manager when it is missing', async () => {
    await startApp(createFakeHost({containers: []}));
    const response = await app.inject({url: '/firewall'});
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('ufw-manager is required');
    expect(response.body).toContain('https://github.com/mahelbir/ufw-manager');
    expect(response.body).not.toContain('Add rule');
  });

  it('shows an error callout when Docker is unreachable', async () => {
    await startApp(createFakeHost({isDockerDown: true}));
    const response = await app.inject({url: '/firewall'});
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('Docker is unreachable');
  });
});

describe('firewall actions', () => {
  it('adds a rule and re-renders the block', async () => {
    const host = createFakeHost();
    await startApp(host);
    const response = await postForm('/firewall/rules', {
      action: 'allow',
      port: '6379',
      protocol: 'tcp',
      source: '10.0.0.5',
      comment: '',
    });
    expect(response.statusCode).toBe(200);
    expect(toastOf(response)).toEqual({type: 'success', message: 'Rule added'});
    expect(response.body).toContain('6379/tcp');
    expect(host.calls).toContainEqual([
      'ufw',
      'allow',
      'proto',
      'tcp',
      'from',
      '10.0.0.5',
      'to',
      'any',
      'port',
      '6379',
    ]);
  });

  it('refuses invalid input with a toast', async () => {
    const host = createFakeHost();
    await startApp(host);
    const response = await postForm('/firewall/rules', {
      action: 'allow',
      port: '22 --dry-run',
      protocol: 'tcp',
    });
    expect(response.statusCode).toBe(422);
    expect(toastOf(response).type).toBe('error');
    expect(host.calls.some(argv => argv[1] === 'allow')).toBe(false);
  });

  it('refuses a deny on the SSH port', async () => {
    const host = createFakeHost();
    await startApp(host);
    const response = await postForm('/firewall/rules', {
      action: 'deny',
      port: '22',
      protocol: 'tcp',
    });
    expect(response.statusCode).toBe(422);
    expect(toastOf(response).message).toContain('SSH');
  });

  it('deletes a rule after checking it', async () => {
    const host = createFakeHost();
    await startApp(host);
    const response = await postForm('/firewall/rules/delete', {
      number: '2',
      signature: '5432/tcp ALLOW FWD 10.0.0.0/24 # office-db',
    });
    expect(response.statusCode).toBe(200);
    expect(toastOf(response).type).toBe('success');
    expect(response.body).not.toContain('office-db');
  });

  it('refuses a stale delete and refreshes the list', async () => {
    const host = createFakeHost();
    await startApp(host);
    const response = await postForm('/firewall/rules/delete', {
      number: '2',
      signature: '6379/tcp ALLOW FWD Anywhere',
    });
    expect(response.statusCode).toBe(200);
    expect(toastOf(response).type).toBe('error');
    expect(response.body).toContain('office-db');
    expect(host.calls.some(argv => argv[2] === 'delete')).toBe(false);
  });

  it('refuses to delete an SSH rule called directly', async () => {
    const host = createFakeHost();
    await startApp(host);
    const response = await postForm('/firewall/rules/delete', {
      number: '1',
      signature: '22/tcp ALLOW IN Anywhere',
    });
    expect(toastOf(response).message).toContain('locked');
    expect(host.calls.some(argv => argv[2] === 'delete')).toBe(false);
  });

  it('deletes the selected rules from the highest number down', async () => {
    const host = createFakeHost();
    host.rules.push('[ 3] 5432/udp                   ALLOW FWD   10.0.0.9');
    await startApp(host);
    const response = await postForm('/firewall/rules/delete-selected', [
      ['rules', '2:5432/tcp ALLOW FWD 10.0.0.0/24 # office-db'],
      ['rules', '3:5432/udp ALLOW FWD 10.0.0.9'],
    ]);
    expect(toastOf(response)).toEqual({
      type: 'success',
      message: '2 rules deleted.',
    });
    const deletes = host.calls.filter(argv => argv[2] === 'delete');
    expect(deletes.map(argv => argv[3])).toEqual(['3', '2']);
  });

  it('asks for a selection before a bulk delete', async () => {
    const host = createFakeHost();
    await startApp(host);
    const response = await postForm('/firewall/rules/delete-selected', {});
    expect(response.statusCode).toBe(422);
    expect(toastOf(response).message).toBe('Select at least one rule.');
  });

  it('deletes nothing when the selection holds an SSH rule', async () => {
    const host = createFakeHost();
    await startApp(host);
    const response = await postForm('/firewall/rules/delete-selected', [
      ['rules', '1:22/tcp ALLOW IN Anywhere'],
      ['rules', '2:5432/tcp ALLOW FWD 10.0.0.0/24 # office-db'],
    ]);
    expect(toastOf(response).message).toContain('locked');
    expect(host.calls.some(argv => argv[2] === 'delete')).toBe(false);
  });
});
