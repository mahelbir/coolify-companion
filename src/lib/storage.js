import {randomBytes} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import * as path from 'node:path';
import {config} from '../config/index.js';

const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;
const KEY_BYTES = 32;

export function getDataFilePath(name) {
  return path.join(config.dataPath, name);
}

export function ensurePrivateFile(filePath) {
  mkdirSync(path.dirname(filePath), {recursive: true, mode: PRIVATE_DIR_MODE});
  try {
    writeFileSync(filePath, '', {flag: 'wx', mode: PRIVATE_FILE_MODE});
  } catch (error) {
    if (error.code !== 'EEXIST') {
      throw error;
    }
  }
  return filePath;
}

export function loadOrCreateKey(name) {
  const filePath = ensurePrivateFile(getDataFilePath(name));
  const existing = readFileSync(filePath, 'utf8').trim();
  if (existing !== '') {
    return existing;
  }
  const key = randomBytes(KEY_BYTES).toString('hex');
  writeFileSync(filePath, `${key}\n`, {mode: PRIVATE_FILE_MODE});
  return key;
}
