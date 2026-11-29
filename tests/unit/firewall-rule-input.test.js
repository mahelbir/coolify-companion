import {describe, expect, it} from 'vitest';
import {
  buildAddRuleArgv,
  buildDeleteRuleArgv,
  ruleInputSchema,
} from '../../src/features/firewall/rule-input.js';

const BASE = {
  action: 'allow',
  port: '5432',
  protocol: 'tcp',
  source: '',
  comment: '',
};

function issueOf(input) {
  const result = ruleInputSchema.safeParse({...BASE, ...input});
  return result.success ? null : result.error.issues[0].message;
}

describe('buildAddRuleArgv', () => {
  it('builds a rule for any source', () => {
    expect(buildAddRuleArgv(BASE)).toEqual([
      'ufw',
      'allow',
      'proto',
      'tcp',
      'from',
      'any',
      'to',
      'any',
      'port',
      '5432',
    ]);
  });

  it('adds a source, a comment and leaves out an any protocol', () => {
    expect(
      buildAddRuleArgv({
        ...BASE,
        action: 'limit',
        port: '22',
        protocol: 'any',
        source: '2001:db8::/32',
        comment: 'office v6',
      }),
    ).toEqual([
      'ufw',
      'limit',
      'from',
      '2001:db8::/32',
      'to',
      'any',
      'port',
      '22',
      'comment',
      'office v6',
    ]);
  });

  it('accepts ranges and lists with a protocol', () => {
    expect(issueOf({port: '5000:5010'})).toBeNull();
    expect(issueOf({port: '80,443,8000:8100', protocol: 'udp'})).toBeNull();
  });

  it('accepts IPv4 and IPv6 addresses and CIDRs', () => {
    for (const source of ['1.2.3.4', '10.0.0.0/8', '::1', 'fe80::/10', 'ANY']) {
      expect(issueOf({source})).toBeNull();
    }
  });

  it.each([
    ['a flag as port', {port: '--dry-run'}],
    ['an extra argument in the port', {port: '22 proto udp'}],
    ['a port above the range', {port: '70000'}],
    ['port zero', {port: '0'}],
    ['a reversed range', {port: '10:5'}],
    [
      'a list that is too long',
      {port: '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16'},
    ],
    ['a range with any protocol', {port: '5000:5010', protocol: 'any'}],
    ['a list with any protocol', {port: '80,443', protocol: 'any'}],
    ['an unknown protocol', {protocol: 'icmp'}],
    ['an unknown action', {action: 'insert'}],
    ['a flag as source', {source: '--force'}],
    ['an extra argument in the source', {source: '1.2.3.4 port 22'}],
    ['a hostname source', {source: 'example.com'}],
    ['an oversized CIDR', {source: '10.0.0.0/33'}],
    ['a flag as comment', {comment: '-x'}],
    ['quotes in a comment', {comment: "it's"}],
    ['a newline in a comment', {comment: 'a\nb'}],
  ])('rejects %s', (label, input) => {
    expect(issueOf(input)).not.toBeNull();
    expect(() => buildAddRuleArgv({...BASE, ...input})).toThrow();
  });
});

describe('buildDeleteRuleArgv', () => {
  it('forces the delete of one number', () => {
    expect(buildDeleteRuleArgv(7)).toEqual(['ufw', '--force', 'delete', '7']);
  });

  it('rejects anything but a positive number', () => {
    expect(() => buildDeleteRuleArgv('1 2')).toThrow();
    expect(() => buildDeleteRuleArgv(0)).toThrow();
    expect(() => buildDeleteRuleArgv('--help')).toThrow();
  });
});
