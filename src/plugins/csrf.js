import cookie from '@fastify/cookie';
import csrfProtection from '@fastify/csrf-protection';
import formbody from '@fastify/formbody';
import fp from 'fastify-plugin';
import {toCookieNames} from '../lib/session.js';
import {loadOrCreateKey} from '../lib/storage.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export default fp(
  async function csrfPlugin(fastify) {
    const cookieKey = loadOrCreateKey('cookie.key');
    const cookieNames = toCookieNames(cookieKey);
    fastify.decorate('cookieNames', cookieNames);
    await fastify.register(cookie, {secret: cookieKey});
    await fastify.register(formbody);
    await fastify.register(csrfProtection, {
      cookieKey: cookieNames.csrf,
      cookieOpts: {
        path: '/',
        signed: true,
        httpOnly: true,
        sameSite: 'lax',
        secure: 'auto',
      },
    });

    fastify.decorateRequest('isSessionless', {
      getter() {
        return this.routeOptions.config?.isSessionless === true;
      },
    });

    fastify.addHook('preValidation', (request, reply, done) => {
      if (SAFE_METHODS.has(request.method) || request.isSessionless) {
        return done();
      }
      fastify.csrfProtection(request, reply, done);
    });
  },
  {name: 'csrf'},
);
