import {mkdtempSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import * as path from 'node:path';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {toAssetUrl, toFingerprint, toVendorUrl} from '../../src/lib/assets.js';

let dir;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'assets-'));
});

afterEach(() => {
  rmSync(dir, {recursive: true, force: true});
});

describe('toFingerprint', () => {
  it('changes with the file content and stays for the same content', () => {
    const file = path.join(dir, 'app.css');
    writeFileSync(file, 'a{}');
    const first = toFingerprint(file);
    expect(toFingerprint(file)).toBe(first);
    writeFileSync(file, 'b{}');
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(toFingerprint(file)).not.toBe(first);
  });

  it('marks a missing file without failing the page', () => {
    expect(toFingerprint(path.join(dir, 'missing.css'))).toBe('missing');
  });
});

describe('asset URLs', () => {
  it('adds a content fingerprint to public and vendor files', () => {
    expect(toAssetUrl('favicon.svg')).toMatch(
      /^\/assets\/favicon\.svg\?v=[\w-]{12}$/,
    );
    expect(toVendorUrl('htmx', 'htmx.min.js')).toMatch(
      /^\/assets\/vendor\/htmx\/htmx\.min\.js\?v=[\w-]{12}$/,
    );
  });

  it('refuses an unknown vendor package', () => {
    expect(() => toVendorUrl('jquery', 'jquery.js')).toThrow(/Unknown vendor/);
  });
});
