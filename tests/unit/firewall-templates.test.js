import {describe, expect, it} from 'vitest';
import {DEFAULT_UFW_MANAGER_IMAGE} from '../../src/config/schema.js';
import {
  findUfwManagerContainer,
  isUfwManagerImage,
} from '../../src/features/firewall/detection.js';
import {
  buildFindTemplatesArgv,
  buildTrustedTemplatesArgv,
  DEFAULT_TEMPLATES_DIR,
  dropAliasTemplates,
  IMAGE_VERSION_LABEL,
  isTemplateTrustEnforced,
  loadTemplates,
  parseTemplateText,
  pickTemplateFiles,
  toTemplatesDir,
} from '../../src/features/firewall/templates.js';

describe('parseTemplateText', () => {
  it('reads a placeholder template', () => {
    expect(parseTemplateText('allow:5432:$1:tcp\n')).toEqual({
      action: 'allow',
      port: '5432',
      source: '',
      protocol: 'tcp',
      hasPlaceholders: true,
    });
  });

  it('skips comments, blanks and fallbacks and uses the first rule line', () => {
    const text = `# office access

$1=curl -s ifconfig.me
limit:22:10.0.0.0/8:both
deny:80:any:tcp
`;
    expect(parseTemplateText(text)).toEqual({
      action: 'limit',
      port: '22',
      source: '10.0.0.0/8',
      protocol: 'any',
      hasPlaceholders: false,
    });
  });

  it('skips lines of a newer template syntax before the rule', () => {
    const text = 'alias: pg, postgres\nport=5432\nallow:5432:$1:tcp\n';
    expect(parseTemplateText(text)).toMatchObject({
      action: 'allow',
      port: '5432',
    });
  });

  it('reads ranges and IPv6 sources that contain colons', () => {
    expect(parseTemplateText('allow:5000:5010:10.0.0.0/8:udp')).toMatchObject({
      port: '5000:5010',
      source: '10.0.0.0/8',
      protocol: 'udp',
    });
    expect(parseTemplateText('allow:5432:2001:db8::/32:tcp')).toMatchObject({
      port: '5432',
      source: '2001:db8::/32',
    });
    expect(parseTemplateText('allow:$1:$2:$3')).toMatchObject({
      port: '',
      source: '',
      protocol: '',
    });
  });

  it.each([
    ['an empty file', ''],
    ['an unknown action', 'insert:22:any:tcp'],
    ['a missing field', 'allow:22:tcp'],
    ['a bad protocol', 'allow:22:any:icmp'],
    ['a bad source', 'allow:22:--force:tcp'],
    ['a bad port', 'allow:abc:any:tcp'],
  ])('rejects %s', (label, text) => {
    expect(parseTemplateText(text)).toBeNull();
  });
});

describe('template files', () => {
  it('reads the folder from the container env', () => {
    expect(toTemplatesDir(['PATH=/bin', 'UFW_TEMPLATES_DIR=/srv/tpl'])).toBe(
      '/srv/tpl',
    );
    expect(toTemplatesDir(['UFW_TEMPLATES_DIR=--evil'])).toBe(
      DEFAULT_TEMPLATES_DIR,
    );
    expect(toTemplatesDir(undefined)).toBe(DEFAULT_TEMPLATES_DIR);
  });

  it('lets custom win over default and ignores foreign paths', () => {
    const dir = '/t';
    const output = [
      '/t/default/pg.tpl',
      '/t/default/ssh.tpl',
      '/t/custom/db/pg.tpl',
      '/t/custom/../../etc/x.tpl',
      '/elsewhere/redis.tpl',
      '/t/default/notes.txt',
    ].join('\n');
    expect(pickTemplateFiles(dir, output)).toEqual([
      {name: 'pg', tree: 'custom', path: '/t/custom/db/pg.tpl'},
      {name: 'ssh', tree: 'default', path: '/t/default/ssh.tpl'},
    ]);
  });

  it('loads templates through exec with argv arrays', async () => {
    const calls = [];
    const files = {
      '/t/custom/office.tpl': 'allow:5432:1.2.3.4/24:tcp',
      '/t/default/pg.tpl': 'allow:5432:$1:tcp',
      '/t/default/broken.tpl': 'nonsense',
    };
    const exec = async (id, argv) => {
      calls.push(argv);
      if (argv[0] === 'find') {
        return {exitCode: 1, stdout: Object.keys(files).join('\n'), stderr: ''};
      }
      return {exitCode: 0, stdout: files[argv[1]], stderr: ''};
    };
    const {templates, refusedTemplates} = await loadTemplates({
      exec,
      containerId: 'abc',
      env: ['UFW_TEMPLATES_DIR=/t'],
    });
    expect(templates.map(template => template.name)).toEqual(['office', 'pg']);
    expect(templates[0]).toMatchObject({tree: 'custom', source: '1.2.3.4/24'});
    expect(refusedTemplates).toEqual([]);
    expect(calls[0]).toEqual(buildFindTemplatesArgv('/t'));
    expect(calls.every(Array.isArray)).toBe(true);
    expect(calls.some(argv => argv[0] === 'sh')).toBe(false);
  });

  it('finds symlinked templates without following symlinked folders', () => {
    expect(buildFindTemplatesArgv('/t')).toEqual([
      'find',
      '/t/custom',
      '/t/default',
      '-maxdepth',
      '10',
      '(',
      '-type',
      'f',
      '-o',
      '-type',
      'l',
      ')',
      '-name',
      '*.tpl',
    ]);
  });

  it('leaves out the templates ufw-manager 3 refuses to run', async () => {
    const calls = [];
    const files = {
      '/t/custom/office.tpl': 'allow:5432:1.2.3.4/24:tcp',
      '/t/default/pg.tpl': 'allow:5432:$1:tcp',
    };
    const exec = async (id, argv) => {
      calls.push(argv);
      if (argv[0] === 'find') {
        return {exitCode: 0, stdout: Object.keys(files).join('\n'), stderr: ''};
      }
      if (argv[0] === 'sh') {
        return {exitCode: 0, stdout: '/t/default/pg.tpl\n', stderr: ''};
      }
      return {exitCode: 0, stdout: files[argv[1]], stderr: ''};
    };
    const {templates, refusedTemplates} = await loadTemplates({
      exec,
      containerId: 'abc',
      env: ['UFW_TEMPLATES_DIR=/t'],
      labels: {[IMAGE_VERSION_LABEL]: '3.0.0'},
    });
    expect(templates.map(template => template.name)).toEqual(['pg']);
    expect(refusedTemplates).toEqual(['office']);
    expect(calls).toContainEqual(
      buildTrustedTemplatesArgv('/t', [
        '/t/custom/office.tpl',
        '/t/default/pg.tpl',
      ]),
    );
    expect(calls).not.toContainEqual(['cat', '/t/custom/office.tpl']);
  });

  it('checks templates only on a ufw-manager that refuses untrusted ones', () => {
    const labelled = version => ({[IMAGE_VERSION_LABEL]: version});
    expect(isTemplateTrustEnforced(labelled('3.0.0'))).toBe(true);
    expect(isTemplateTrustEnforced(labelled('3.10.2'))).toBe(true);
    expect(isTemplateTrustEnforced(labelled('2.1.1'))).toBe(false);
    expect(isTemplateTrustEnforced(labelled('latest'))).toBe(false);
    expect(isTemplateTrustEnforced({})).toBe(false);
    expect(isTemplateTrustEnforced(undefined)).toBe(false);
  });
});

describe('dropAliasTemplates', () => {
  function template(name, rule, tree = 'default') {
    return {name, tree, ...parseTemplateText(rule)};
  }

  it('keeps the longest name of templates with the same rule', () => {
    const kept = dropAliasTemplates([
      template('pg', 'allow:5432:$1:tcp'),
      template('postgresql', 'allow:5432:$1:tcp'),
      template('postgres', 'allow:5432:$1:tcp'),
      template('redis', 'allow:6379:$1:tcp'),
      template('pg-office', 'allow:5432:10.0.0.0/8:tcp'),
    ]);
    expect(kept.map(item => item.name)).toEqual([
      'pg-office',
      'postgresql',
      'redis',
    ]);
  });

  it('prefers a custom template over a longer default one', () => {
    const kept = dropAliasTemplates([
      template('postgresql', 'allow:5432:$1:tcp'),
      template('db', 'allow:5432:$1:tcp', 'custom'),
    ]);
    expect(kept.map(item => item.name)).toEqual(['db']);
  });
});

describe('ufw-manager detection', () => {
  it.each([
    'mahelbir/ufw-manager',
    'mahelbir/ufw-manager:latest',
    'docker.io/mahelbir/ufw-manager:1.2',
    'ghcr.io/mahelbir/ufw-manager',
    'ghcr.io/mahelbir/ufw-manager:2.1.1',
    'registry.example.com:5000/mahelbir/ufw-manager:latest',
    'localhost/mahelbir/ufw-manager',
    'mahelbir/ufw-manager@sha256:abc',
    'mahelbir/ufw-manager:latest@sha256:abc',
  ])('matches %s', reference => {
    expect(isUfwManagerImage(reference, DEFAULT_UFW_MANAGER_IMAGE)).toBe(true);
  });

  it.each([
    'mahelbir/ufw-manager-fork',
    'someone/ufw-manager',
    'ghcr.io/someone/ufw-manager',
    'ghcr.io/org/mahelbir/ufw-manager',
    'ufw-manager',
    'sha256:abc',
    '',
  ])('ignores %s', reference => {
    expect(isUfwManagerImage(reference, DEFAULT_UFW_MANAGER_IMAGE)).toBe(false);
  });

  it('matches a configured fork on any registry', () => {
    expect(
      isUfwManagerImage(
        'ghcr.io/someone/ufw-manager:1.0',
        'someone/ufw-manager',
      ),
    ).toBe(true);
    expect(
      isUfwManagerImage(
        'someone/ufw-manager',
        'ghcr.io/someone/ufw-manager:latest',
      ),
    ).toBe(true);
    expect(
      isUfwManagerImage('mahelbir/ufw-manager', 'someone/ufw-manager'),
    ).toBe(false);
  });

  it('picks only a running container', () => {
    const containers = [
      {Id: '1', Image: 'mahelbir/ufw-manager', State: 'exited', Names: ['/a']},
      {Id: '2', Image: 'nginx', State: 'running', Names: ['/b']},
      {
        Id: '3',
        Image: 'mahelbir/ufw-manager:latest',
        State: 'running',
        Names: ['/ufw-manager'],
      },
    ];
    expect(
      findUfwManagerContainer(containers, DEFAULT_UFW_MANAGER_IMAGE),
    ).toEqual({
      id: '3',
      name: 'ufw-manager',
      image: 'mahelbir/ufw-manager:latest',
    });
    expect(
      findUfwManagerContainer(
        containers.slice(0, 2),
        DEFAULT_UFW_MANAGER_IMAGE,
      ),
    ).toBeNull();
  });
});
