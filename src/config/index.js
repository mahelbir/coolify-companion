import {mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import isInsideContainer from 'is-inside-container';
import {deepFreeze} from 'melperjs';
import {z} from 'zod';
import {getEnvSchema} from './schema.js';

const appPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

if (process.env.NODE_ENV !== 'test') {
  try {
    process.loadEnvFile(path.join(appPath, '.env'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
}

const parsed = getEnvSchema().safeParse(process.env);
if (!parsed.success) {
  console.error(
    `Invalid environment configuration:\n${z.prettifyError(parsed.error)}`,
  );
  process.exit(1);
}
const env = parsed.data;

const {homepage} = JSON.parse(
  readFileSync(path.join(appPath, 'package.json'), 'utf8'),
);

export const config = deepFreeze({
  sourceUrl: homepage,
  env: env.NODE_ENV,
  isDev: env.NODE_ENV === 'development',
  isTest: env.NODE_ENV === 'test',

  appPath,
  srcPath: path.join(appPath, 'src'),
  viewsPath: path.join(appPath, 'src/views'),
  publicPath: path.join(appPath, 'public'),
  dataPath:
    env.NODE_ENV === 'test'
      ? mkdtempSync(path.join(tmpdir(), 'coolify-companion-'))
      : path.join(appPath, 'data'),

  port: env.PORT,
  host: isInsideContainer() ? '0.0.0.0' : '127.0.0.1',
  logLevel: env.LOG_LEVEL,
  password: env.SERVICE_PASSWORD_COMPANION,
  ufwManagerImage: env.UFW_MANAGER_IMAGE,
});
