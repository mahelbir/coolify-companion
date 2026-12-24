import fp from 'fastify-plugin';
import {StatusCodes} from 'http-status-codes';
import {config} from '../config/index.js';
import {isSecretMatch} from '../lib/secret-match.js';
import {
  createSessionValue,
  isSessionValid,
  SESSION_MAX_AGE_MS,
  toPasswordTag,
} from '../lib/session.js';
import {loadOrCreateKey} from '../lib/storage.js';

const OPEN_PATHS = new Set(['/health', '/login']);
const OPEN_PREFIX = '/assets/';
const LOGIN_PATH = '/login';

function isOpenPath(pathname) {
  return OPEN_PATHS.has(pathname) || pathname.startsWith(OPEN_PREFIX);
}

export default fp(
  async function loginPlugin(fastify, {password = config.password} = {}) {
    const isLoginRequired = password !== '';
    const sessionCookie = fastify.cookieNames.session;
    const passwordTag = isLoginRequired
      ? toPasswordTag(password, loadOrCreateKey('session.key'))
      : '';

    fastify.decorate('isLoginRequired', isLoginRequired);
    fastify.decorate('isPasswordMatch', input =>
      isSecretMatch(input, password),
    );

    fastify.decorateRequest('isSignedIn', {
      getter() {
        const raw = this.cookies[sessionCookie];
        if (!isLoginRequired || !raw) {
          return false;
        }
        const {valid: isValid, value} = this.unsignCookie(raw);
        return isValid && isSessionValid(value, passwordTag);
      },
    });

    fastify.decorateReply('signIn', function signIn() {
      return this.setCookie(sessionCookie, createSessionValue(passwordTag), {
        path: '/',
        signed: true,
        httpOnly: true,
        sameSite: 'lax',
        secure: 'auto',
        maxAge: SESSION_MAX_AGE_MS / 1000,
      });
    });

    fastify.decorateReply('signOut', function signOut() {
      return this.clearCookie(sessionCookie, {path: '/'});
    });

    if (!isLoginRequired) {
      return;
    }

    fastify.addHook('onRequest', async (request, reply) => {
      const {pathname, search} = new URL(request.url, 'http://local');
      if (isOpenPath(pathname) || request.isSessionless || request.isSignedIn) {
        return;
      }
      if (request.isHtmx) {
        return reply
          .code(StatusCodes.UNAUTHORIZED)
          .header('HX-Redirect', LOGIN_PATH)
          .send();
      }
      if (request.method === 'GET') {
        const next = encodeURIComponent(`${pathname}${search}`);
        return reply.redirect(`${LOGIN_PATH}?next=${next}`);
      }
      return reply.code(StatusCodes.UNAUTHORIZED).send();
    });
  },
  {name: 'login', dependencies: ['csrf', 'view']},
);
