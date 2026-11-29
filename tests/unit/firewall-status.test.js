import {describe, expect, it} from 'vitest';
import {
  parseEndpoint,
  parseUfwStatus,
} from '../../src/features/firewall/ufw-status.js';

const ACTIVE_OUTPUT = `Status: active

     To                         Action      From
     --                         ------      ----
[ 1] 22/tcp                     ALLOW IN    Anywhere
[ 2] OpenSSH                    ALLOW IN    Anywhere
[ 3] 5432/tcp                   ALLOW FWD   10.0.0.0/24                # office-db
[ 4] 80,443/tcp                 ALLOW FWD   Anywhere
[ 5] 6000:6007/udp              DENY FWD    192.168.1.5
[ 6] 172.17.0.2 3306/tcp        ALLOW FWD   203.0.113.7
[ 7] Anywhere                   DENY IN     198.51.100.0/24
[ 8] Nginx Full                 ALLOW IN    Anywhere
[ 9] 22/tcp                     LIMIT IN    Anywhere                   # rate limit ssh
[10] Anywhere on docker0        ALLOW FWD   Anywhere on eth0
[11] 25/tcp                     REJECT OUT  Anywhere (out)
[12] 22/tcp (v6)                ALLOW IN    Anywhere (v6)
[13] 5432/tcp (v6)              ALLOW FWD   2001:db8::/32              # office-db v6
[14] OpenSSH (v6)               ALLOW IN    Anywhere (v6)
[15] 8080                       ALLOW IN    2001:db8::1
`;

describe('parseUfwStatus', () => {
  const {status, isActive, rules} = parseUfwStatus(ACTIVE_OUTPUT);

  it('reads the status and every numbered rule', () => {
    expect(status).toBe('active');
    expect(isActive).toBe(true);
    expect(rules.map(rule => rule.number)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    ]);
  });

  it('parses a plain IPv4 rule', () => {
    expect(rules[0]).toMatchObject({
      to: '22/tcp',
      from: 'Anywhere',
      action: 'allow',
      direction: 'in',
      isRoute: false,
      isV6: false,
      comment: '',
      destination: {address: 'any', ports: '22', protocol: 'tcp', app: null},
    });
  });

  it('parses an application profile', () => {
    expect(rules[1].destination.app).toBe('OpenSSH');
    expect(rules[7].destination.app).toBe('Nginx Full');
  });

  it('parses route rules with comments, lists and ranges', () => {
    expect(rules[2]).toMatchObject({
      action: 'allow',
      direction: 'fwd',
      isRoute: true,
      comment: 'office-db',
      source: {address: '10.0.0.0/24'},
    });
    expect(rules[3].destination.portRanges).toEqual([
      {from: 80, to: 80},
      {from: 443, to: 443},
    ]);
    expect(rules[4]).toMatchObject({
      action: 'deny',
      destination: {portRanges: [{from: 6000, to: 6007}], protocol: 'udp'},
    });
  });

  it('parses a destination address with a port', () => {
    expect(rules[5].destination).toMatchObject({
      address: '172.17.0.2',
      ports: '3306',
      protocol: 'tcp',
    });
  });

  it('treats a missing port as every port', () => {
    expect(rules[6].destination).toMatchObject({
      address: 'any',
      ports: null,
      app: null,
    });
  });

  it('parses limit, interfaces and outgoing rules', () => {
    expect(rules[8]).toMatchObject({
      action: 'limit',
      comment: 'rate limit ssh',
    });
    expect(rules[9].destination.interface).toBe('docker0');
    expect(rules[9].source.interface).toBe('eth0');
    expect(rules[10]).toMatchObject({
      action: 'reject',
      direction: 'out',
      from: 'Anywhere',
    });
  });

  it('parses IPv6 rows', () => {
    expect(rules[11]).toMatchObject({isV6: true, to: '22/tcp'});
    expect(rules[12]).toMatchObject({
      isV6: true,
      comment: 'office-db v6',
      source: {address: '2001:db8::/32'},
    });
    expect(rules[13]).toMatchObject({
      isV6: true,
      destination: {app: 'OpenSSH'},
    });
    expect(rules[14]).toMatchObject({
      destination: {ports: '8080', protocol: 'any'},
      source: {address: '2001:db8::1'},
    });
  });

  it('keeps a signature without the rule number', () => {
    expect(rules[2].signature).toBe(
      '5432/tcp ALLOW FWD 10.0.0.0/24 # office-db',
    );
  });

  it('reads an inactive firewall', () => {
    expect(parseUfwStatus('Status: inactive\n')).toEqual({
      status: 'inactive',
      isActive: false,
      rules: [],
    });
  });

  it('reports an unknown status for unexpected output', () => {
    expect(parseUfwStatus('ERROR: problem running ufw').status).toBe('unknown');
  });
});

describe('parseEndpoint', () => {
  it('reads an address with only a protocol', () => {
    expect(parseEndpoint('Anywhere/tcp').endpoint).toMatchObject({
      address: 'any',
      ports: null,
      protocol: 'tcp',
    });
  });

  it('does not mistake an IPv6 address for a port list', () => {
    expect(parseEndpoint('2001::1').endpoint).toMatchObject({
      address: '2001::1',
      ports: null,
    });
  });
});
