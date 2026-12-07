import helmet from '@fastify/helmet';
import fp from 'fastify-plugin';
import {ADDRESS_LOOKUP_URL} from '../features/firewall/rule-input.js';

export default fp(
  async function helmetPlugin(fastify) {
    await fastify.register(helmet, {
      enableCSPNonces: true,
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'", "'unsafe-eval'"],
          'style-src': ["'self'"],
          'style-src-attr': ["'unsafe-inline'"],
          'img-src': ["'self'", 'data:'],
          'font-src': ["'self'"],
          'connect-src': ["'self'", ADDRESS_LOOKUP_URL],
          'object-src': ["'none'"],
          'base-uri': ["'none'"],
          'form-action': ["'self'"],
          'frame-ancestors': ["'none'"],
        },
      },
      strictTransportSecurity: {includeSubDomains: false},
      xFrameOptions: {action: 'deny'},
    });
  },
  {name: 'helmet'},
);
