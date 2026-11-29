import {SETTINGS_NAV} from '../lib/nav.js';

export default async function rootRoutes(fastify) {
  fastify.get('/', async (request, reply) => reply.redirect(SETTINGS_NAV.href));

  fastify.get('/health', async () => ({status: 'ok'}));
}
