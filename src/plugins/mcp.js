import fp from 'fastify-plugin';
import {StatusCodes} from 'http-status-codes';
import {createAuthorization} from '../features/mcp/authorization.js';
import {connections} from '../features/mcp/connections.js';
import {openCoolifyUpstream} from '../features/mcp/coolify-upstream.js';
import {operations} from '../features/operations.js';
import {createToolHandler} from '../lib/operation-tools.js';
import {toPublicError} from '../lib/public-error.js';
import {settings} from '../lib/settings.js';
import {loadOrCreateKey} from '../lib/storage.js';

const SERVER_INFO = Object.freeze({
  name: 'coolify-companion',
  version: '1.0.0',
  instructions:
    'Coolify Companion runs next to Coolify on one server. Its tools update resource images (updates_), stage backups (backups_), manage the UFW firewall (firewall_), save the Coolify API token (settings_) and manage connected AI tools (mcp_). Every call acts on the live server. A result has a status (success, invalid or refused), a message and the details. Read with a list or get tool before you change something, and name resources by the key the lists show.',
});

const OFF_MESSAGE =
  'There is nothing at this address. To connect a tool, turn MCP on in the settings of Coolify Companion.';

export default fp(
  async function mcpPlugin(fastify) {
    const storageKey = loadOrCreateKey('mcp.key');
    const replies = new WeakMap();
    let active = {address: null, epoch: null, authorization: null};

    async function renderError(rawRequest, error) {
      const {statusCode, isInternal, message} = toPublicError(error);
      return fastify.view('pages/error.njk', {
        statusCode,
        heading: 'The tool could not connect',
        message: isInternal
          ? message
          : `${error.error_description ?? message}. Start again from your tool.`,
        isNavigable: true,
        csrfToken: '',
        cspNonce: replies.get(rawRequest)?.cspNonce?.script,
      });
    }

    async function readAuthorization() {
      const {isEnabled, address} = await settings.get('mcp');
      if (!isEnabled) {
        return null;
      }
      const epoch = connections.getEpoch();
      if (active.address !== address || active.epoch !== epoch) {
        active = {
          address,
          epoch,
          authorization: createAuthorization({
            address,
            epoch,
            storageKey,
            cookieNames: fastify.cookieNames,
            connections,
            renderError,
            log: fastify.log,
          }),
        };
      }
      return active.authorization;
    }

    fastify.decorate(
      'mcpTools',
      createToolHandler(operations, {
        ...SERVER_INFO,
        log: fastify.log,
        openUpstream: openCoolifyUpstream,
      }),
    );

    fastify.decorateRequest('mcpAuthorization', null);

    fastify.decorate('requireMcp', async function requireMcp(request) {
      request.mcpAuthorization = await readAuthorization();
      if (request.mcpAuthorization === null) {
        throw Object.assign(new Error(OFF_MESSAGE), {
          statusCode: StatusCodes.NOT_FOUND,
        });
      }
    });

    fastify.decorateReply('answerMcpSignIn', function answerMcpSignIn() {
      const {raw, mcpAuthorization} = this.request;
      replies.set(raw, this);
      this.hijack();
      mcpAuthorization.respond(raw, this.raw);
    });

    fastify.addHook('onClose', async () => fastify.mcpTools.close());
  },
  {name: 'mcp', dependencies: ['csrf', 'view']},
);
