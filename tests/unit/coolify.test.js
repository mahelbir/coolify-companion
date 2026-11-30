import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  describeTokenCheck,
  parseDeployBody,
  toCoolifyPublicUrl,
  toNetworkRanges,
} from '../../src/lib/coolify.js';
import {createExpiringCache} from '../../src/lib/expiring-cache.js';

const publicAddress = {ipv4: '203.0.113.7', ipv6: '', port: '8000'};

describe('describeTokenCheck', () => {
  it('accepts a valid token', () => {
    expect(describeTokenCheck({isValid: true, status: 400})).toBeNull();
  });

  it('explains a rejected token', () => {
    expect(describeTokenCheck({isValid: false, status: 401})).toMatch(
      /rejected/,
    );
    expect(describeTokenCheck({isValid: false, status: 403})).toMatch(
      /API access/,
    );
    expect(describeTokenCheck({isValid: false, status: 502})).toMatch(/502/);
  });
});

describe('toNetworkRanges', () => {
  it('lists every subnet of the Coolify network', () => {
    const network = {
      IPAM: {Config: [{Subnet: '10.0.1.0/24'}, {Subnet: 'fd00::/64'}, {}]},
    };
    expect(toNetworkRanges(network)).toEqual(['10.0.1.0/24', 'fd00::/64']);
  });

  it('lists nothing when the network is missing', () => {
    expect(toNetworkRanges(null)).toEqual([]);
    expect(toNetworkRanges({IPAM: {Config: null}})).toEqual([]);
  });
});

describe('toCoolifyPublicUrl', () => {
  it.each([
    ['https://coolify.example.com', 'https://coolify.example.com'],
    ['https://coolify.example.com/', 'https://coolify.example.com'],
    ['http://10.0.0.5:8000', 'http://10.0.0.5:8000'],
    [' https://example.com/coolify/ ', 'https://example.com/coolify'],
    ['https://user:pass@example.com/?q=1#x', 'https://example.com'],
  ])('accepts the FQDN %s', (fqdn, expected) => {
    expect(toCoolifyPublicUrl({fqdn, ...publicAddress})).toBe(expected);
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://example.com',
    'coolify.example.com',
    '',
    null,
  ])('rejects the FQDN %s', fqdn => {
    expect(toCoolifyPublicUrl({fqdn})).toBe(null);
  });

  it.each(['', 'javascript:alert(1)'])(
    'falls back to the public IPv4 for the FQDN %j',
    fqdn => {
      expect(toCoolifyPublicUrl({fqdn, ...publicAddress})).toBe(
        'http://203.0.113.7:8000',
      );
    },
  );

  it('falls back to the public IPv6 in brackets', () => {
    expect(
      toCoolifyPublicUrl({ipv4: '', ipv6: '2001:db8::7', port: '8000'}),
    ).toBe('http://[2001:db8::7]:8000');
  });

  it.each([
    {ipv4: '203.0.113.7', port: ''},
    {ipv4: '203.0.113.7', port: '0'},
    {ipv4: '203.0.113.7', port: 'abc'},
    {ipv4: 'evil.example', ipv6: 'not-ip', port: '8000'},
    {ipv4: '', ipv6: '', port: '8000'},
  ])('returns null without a usable address and port: %j', address => {
    expect(toCoolifyPublicUrl({fqdn: '', ...address})).toBe(null);
  });
});

describe('parseDeployBody', () => {
  it('parses a JSON body', () => {
    expect(parseDeployBody('{"deployments":[]}')).toEqual({deployments: []});
  });

  it.each(['', 'Deployment queued.', '<html></html>'])(
    'returns null for the non-JSON body %j',
    text => {
      expect(parseDeployBody(text)).toBe(null);
    },
  );
});

describe('createExpiringCache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reloads an empty result once the time is up', async () => {
    const load = vi.fn().mockResolvedValueOnce(null).mockResolvedValue('url');
    const read = createExpiringCache(load, {ttlMs: 1000, fallback: null});
    expect(await read()).toBe(null);
    vi.advanceTimersByTime(999);
    expect(await read()).toBe(null);
    vi.advanceTimersByTime(1);
    expect(await read()).toBe('url');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('retries right away after a failure', async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue('url');
    const read = createExpiringCache(load, {ttlMs: 1000, fallback: 'none'});
    expect(await read()).toBe('none');
    expect(await read()).toBe('url');
  });
});
