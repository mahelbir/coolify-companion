import {MAIN_NAV} from '../lib/nav.js';

export default async function rootRoutes(fastify) {
  fastify.get('/', async (request, reply) => reply.redirect(MAIN_NAV[0].href));

  fastify.get('/health', async () => ({status: 'ok'}));
}
