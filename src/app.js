import * as path from 'node:path';
import AutoLoad from '@fastify/autoload';
import {config} from './config/index.js';

export default async function app(fastify, opts) {
  await fastify.register(AutoLoad, {
    dir: path.join(config.srcPath, 'plugins'),
    options: opts,
  });

  await fastify.register(AutoLoad, {
    dir: path.join(config.srcPath, 'routes'),
    options: opts,
  });
}
