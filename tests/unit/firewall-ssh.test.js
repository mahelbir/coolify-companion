import {describe, expect, it} from 'vitest';
import {parsePortSpec} from '../../src/features/firewall/ports.js';
import {
  doPortsCoverSsh,
  isBlockingSshRule,
  isRuleLocked,
} from '../../src/features/firewall/ssh-guard.js';
import {
  detectSshPorts,
  parseSshdConfig,
} from '../../src/features/firewall/ssh-ports.js';
import {parseRuleLine} from '../../src/features/firewall/ufw-status.js';

function fakeHost(files) {
  const readFile = async filePath => {
    if (!(filePath in files)) {
      throw Object.assign(new Error('missing'), {code: 'ENOENT'});
    }
    return files[filePath];
  };
  const expandGlob = async pattern => {
    const matcher = new RegExp(
      `^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`,
    );
    return Object.keys(files).filter(filePath => matcher.test(filePath));
  };
  return {readFile, expandGlob};
}

describe('parseSshdConfig', () => {
  it('reads Port, ListenAddress and Include directives', () => {
    expect(
      parseSshdConfig(`# Port 99
Port 2222
port=2223
ListenAddress 0.0.0.0:2200
ListenAddress [::1]:2201
ListenAddress 10.0.0.1
Include /etc/ssh/sshd_config.d/*.conf "extra conf"
`),
    ).toEqual({
      ports: [2222, 2223],
      listenAddresses: [
        {address: '0.0.0.0:2200', port: 2200},
        {address: '[::1]:2201', port: 2201},
        {address: '10.0.0.1', port: null},
      ],
      includes: ['/etc/ssh/sshd_config.d/*.conf', 'extra conf'],
    });
  });
});

describe('detectSshPorts', () => {
  it('defaults to 22 without a config', async () => {
    expect((await detectSshPorts(fakeHost({}))).ports).toEqual([22]);
  });

  it('defaults to 22 when no port is set', async () => {
    const host = fakeHost({'/etc/ssh/sshd_config': 'PermitRootLogin no\n'});
    expect((await detectSshPorts(host)).ports).toEqual([22]);
  });

  it('follows absolute and relative includes with several Port lines', async () => {
    const host = fakeHost({
      '/etc/ssh/sshd_config':
        'Include /etc/ssh/sshd_config.d/*.conf\nInclude local/*.conf\n',
      '/etc/ssh/sshd_config.d/10-port.conf': 'Port 2222\nPort 2223\n',
      '/etc/ssh/sshd_config.d/20-loop.conf': 'Include /etc/ssh/sshd_config\n',
      '/etc/ssh/local/listen.conf': 'ListenAddress 192.0.2.1:4022\n',
    });
    expect((await detectSshPorts(host)).ports).toEqual([2222, 2223, 4022]);
  });

  it('uses only explicit listen ports when every ListenAddress has one', async () => {
    const host = fakeHost({
      '/etc/ssh/sshd_config': 'ListenAddress [::]:2022\n',
    });
    expect((await detectSshPorts(host)).ports).toEqual([2022]);
  });

  it('keeps 22 next to a bare ListenAddress', async () => {
    const host = fakeHost({
      '/etc/ssh/sshd_config':
        'ListenAddress 0.0.0.0\nListenAddress 127.0.0.1:2022\n',
    });
    expect((await detectSshPorts(host)).ports).toEqual([22, 2022]);
  });

  it('reports a read error and keeps going', async () => {
    const host = {
      readFile: async () => {
        throw Object.assign(new Error('denied'), {code: 'EACCES'});
      },
      expandGlob: async () => [],
    };
    const result = await detectSshPorts(host);
    expect(result.ports).toEqual([22]);
    expect(result.errors[0]).toContain('denied');
  });
});

describe('SSH coverage', () => {
  const ssh = [22, 2222];

  it.each([
    ['22', 'tcp', true],
    ['2222', 'any', true],
    ['20:30', 'tcp', true],
    ['80,443,2000:3000', 'tcp', true],
    ['80,443', 'tcp', false],
    ['23:2221', 'tcp', false],
    ['22', 'udp', false],
  ])('ports %s/%s cover SSH: %s', (ports, protocol, isCovered) => {
    expect(
      doPortsCoverSsh({portRanges: parsePortSpec(ports), protocol}, ssh),
    ).toBe(isCovered);
  });

  it('locks rules on SSH ports, SSH profiles and every-port rules', () => {
    const locked = [
      '[ 1] 22/tcp                     ALLOW IN    Anywhere',
      '[ 2] OpenSSH                    ALLOW IN    Anywhere',
      '[ 3] ssh (v6)                   ALLOW IN    Anywhere (v6)',
      '[ 4] 2000:3000/tcp              ALLOW FWD   10.0.0.0/8',
      '[ 5] Anywhere                   ALLOW IN    203.0.113.7',
    ];
    const open = [
      '[ 6] 5432/tcp                   ALLOW FWD   10.0.0.0/8',
      '[ 7] Nginx Full                 ALLOW IN    Anywhere',
      '[ 8] 22/udp                     ALLOW IN    Anywhere',
    ];
    for (const line of locked) {
      expect(isRuleLocked(parseRuleLine(line), ssh)).toBe(true);
    }
    for (const line of open) {
      expect(isRuleLocked(parseRuleLine(line), ssh)).toBe(false);
    }
  });

  it('refuses deny and reject on SSH but allows limit', () => {
    const rule = {portRanges: parsePortSpec('20:25'), protocol: 'tcp'};
    expect(isBlockingSshRule({...rule, action: 'deny'}, ssh)).toBe(true);
    expect(isBlockingSshRule({...rule, action: 'reject'}, ssh)).toBe(true);
    expect(isBlockingSshRule({...rule, action: 'limit'}, ssh)).toBe(false);
    expect(isBlockingSshRule({...rule, action: 'allow'}, ssh)).toBe(false);
    expect(
      isBlockingSshRule(
        {action: 'deny', portRanges: parsePortSpec('80'), protocol: 'tcp'},
        ssh,
      ),
    ).toBe(false);
  });
});
