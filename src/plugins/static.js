import fastifyStatic from '@fastify/static';
import fp from 'fastify-plugin';
import {
  ASSET_PREFIX,
  ASSET_ROOT,
  getVendorDistPath,
  VENDOR_PACKAGES,
  VENDOR_PREFIX,
} from '../lib/assets.js';

export default fp(
  async function staticPlugin(fastify) {
    await fastify.register(fastifyStatic, {
      root: ASSET_ROOT,
      prefix: `${ASSET_PREFIX}/`,
      dotfiles: 'ignore',
      maxAge: '1h',
    });
    for (const [name, packageName] of Object.entries(VENDOR_PACKAGES)) {
      await fastify.register(fastifyStatic, {
        root: getVendorDistPath(packageName),
        prefix: `${VENDOR_PREFIX}/${name}/`,
        decorateReply: false,
        dotfiles: 'ignore',
        maxAge: '1d',
      });
    }
  },
  {name: 'static'},
);
