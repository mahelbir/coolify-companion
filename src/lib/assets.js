import {createHash} from 'node:crypto';
import {readFileSync, statSync} from 'node:fs';
import * as path from 'node:path';
import {config} from '../config/index.js';

export const ASSET_PREFIX = '/assets';
export const ASSET_ROOT = path.join(config.publicPath, 'assets');
export const VENDOR_PREFIX = `${ASSET_PREFIX}/vendor`;
const FINGERPRINT_LENGTH = 12;
const MISSING_FINGERPRINT = 'missing';

export const VENDOR_PACKAGES = Object.freeze({
  alpine: 'alpinejs',
  'alpine-anchor': '@alpinejs/anchor',
  'alpine-collapse': '@alpinejs/collapse',
  'alpine-focus': '@alpinejs/focus',
  htmx: 'htmx.org',
});

const fingerprints = new Map();

export function getVendorDistPath(packageName) {
  return path.join(config.appPath, 'node_modules', packageName, 'dist');
}

export function toFingerprint(filePath) {
  const stats = statSync(filePath, {throwIfNoEntry: false});
  if (!stats) {
    return MISSING_FINGERPRINT;
  }
  const key = `${stats.mtimeMs}:${stats.size}`;
  const cached = fingerprints.get(filePath);
  if (cached?.key === key) {
    return cached.hash;
  }
  const hash = createHash('sha256')
    .update(readFileSync(filePath))
    .digest('base64url')
    .slice(0, FINGERPRINT_LENGTH);
  fingerprints.set(filePath, {key, hash});
  return hash;
}

export function toAssetUrl(file) {
  const version = toFingerprint(path.join(ASSET_ROOT, file));
  return `${ASSET_PREFIX}/${file}?v=${version}`;
}

export function toVendorUrl(name, file) {
  const packageName = VENDOR_PACKAGES[name];
  if (packageName === undefined) {
    throw new Error(`Unknown vendor package "${name}"`);
  }
  const version = toFingerprint(
    path.join(getVendorDistPath(packageName), file),
  );
  return `${VENDOR_PREFIX}/${name}/${file}?v=${version}`;
}
