import fp from 'fastify-plugin';
import {settings, state} from '../lib/settings.js';

const STORES = Object.freeze([settings, state]);

export default fp(
  async function settingsPlugin(fastify) {
    fastify.addHook('onReady', async () => {
      for (const store of STORES) {
        store.startPolling();
      }
    });
    fastify.addHook('onClose', async () => {
      for (const store of STORES) {
        store.stopPolling();
      }
    });
  },
  {name: 'settings'},
);
