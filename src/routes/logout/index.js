export default async function logoutRoutes(fastify) {
  fastify.post('/', async (request, reply) =>
    reply.signOut().redirect('/login'),
  );
}
