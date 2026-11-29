import Fastify, {LogController} from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import app from './app.js';
import {loggerOptions} from './lib/logger.js';

/**
 * @param {import('fastify').FastifyServerOptions} [options]
 * @param {Object} [appOptions]
 * @param {string} [appOptions.password]
 * @returns {import('fastify').FastifyInstance}
 */
export function buildApp(options = {}, appOptions = {}) {
  const fastify = Fastify({
    routerOptions: {
      ignoreTrailingSlash: true,
    },
    logger: loggerOptions,
    logController: new LogController({disableRequestLogging: true}),
    keepAliveTimeout: 90000,
    pluginTimeout: 15000,
    ...options,
  });

  fastify.setValidatorCompiler(validatorCompiler);
  fastify.setSerializerCompiler(serializerCompiler);
  fastify.register(app, appOptions);

  return fastify;
}
