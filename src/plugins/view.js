import {readFileSync} from 'node:fs';
import * as path from 'node:path';
import view from '@fastify/view';
import fp from 'fastify-plugin';
import nunjucks from 'nunjucks';
import {config} from '../config/index.js';
import {ADDRESS_LOOKUP_URL} from '../features/firewall/rule-input.js';
import {getCoolifyPublicUrl} from '../lib/coolify.js';
import {formatDateTime, formatRelative} from '../lib/datetime.js';
import {buildNav} from '../lib/nav.js';
import {INTERVAL_EXAMPLES} from '../lib/settings-fields.js';
import {toAssetUrl, toVendorUrl} from '../lib/assets.js';

const POLL_INTERVAL = '2s';
const NON_ASCII = /[\u007f-￿]/g;

function toHeaderJson(value) {
  return JSON.stringify(value).replace(
    NON_ASCII,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

const icons = JSON.parse(
  readFileSync(path.join(config.viewsPath, 'vendor/icons.json'), 'utf8'),
);

export function configureViewEnvironment(env) {
  env.addGlobal('icons', icons);
  env.addGlobal('assetUrl', toAssetUrl);
  env.addGlobal('vendorUrl', toVendorUrl);
  env.addGlobal('addressLookupUrl', ADDRESS_LOOKUP_URL);
  env.addGlobal('intervalExamples', INTERVAL_EXAMPLES);
  env.addGlobal('pollInterval', POLL_INTERVAL);
  env.addFilter('relativeTime', formatRelative);
  env.addFilter('dateTime', formatDateTime);
}

export default fp(
  async function viewPlugin(fastify) {
    await fastify.register(view, {
      engine: {nunjucks},
      templates: config.viewsPath,
      production: !config.isDev,
      defaultContext: {
        sourceUrl: config.sourceUrl,
      },
      options: {onConfigure: configureViewEnvironment},
    });

    fastify.decorateRequest('isHtmx', {
      getter() {
        return this.headers['hx-request'] === 'true';
      },
    });

    fastify.decorateRequest('htmxTarget', {
      getter() {
        const [, id] = /#([^#]+)$/.exec(this.headers['hx-target'] ?? '') ?? [];
        return id ?? null;
      },
    });

    fastify.decorateReply('page', async function page(template, data = {}) {
      const request = this.request;
      const coolifyPublicUrl = await getCoolifyPublicUrl();
      return this.viewAsync(template, {
        nav: buildNav(new URL(request.url, 'http://local').pathname),
        isLoginRequired: this.server.isLoginRequired,
        csrfToken: this.generateCsrf(),
        cspNonce: this.cspNonce?.script,
        coolifyPublicUrl,
        ...data,
      });
    });

    fastify.decorateReply('trigger', function trigger(name, detail = true) {
      const current = this.getHeader('HX-Trigger');
      const events = current ? JSON.parse(current) : {};
      this.header('HX-Trigger', toHeaderJson({...events, [name]: detail}));
      return this;
    });

    fastify.decorateReply('toast', function toast(type, message) {
      return this.trigger('toast', {type, message});
    });

    fastify.addHook('onSend', async (request, reply) => {
      const type = String(reply.getHeader('content-type') ?? '');
      if (type.startsWith('text/html') && !reply.hasHeader('cache-control')) {
        reply.header('cache-control', 'no-store');
      }
    });
  },
  {name: 'view', dependencies: ['helmet', 'csrf']},
);
