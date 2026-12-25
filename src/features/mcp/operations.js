import {Mutex} from 'es-toolkit';
import {z} from 'zod';
import {defineOperation, refuse, succeed} from '../../lib/operations.js';
import {runLimited} from '../../lib/run-limited.js';
import {patchSettings, settings} from '../../lib/settings.js';
import {MCP_PATH} from './authorization.js';
import {describeRedirect, toClientName} from './client-description.js';
import {connections} from './connections.js';
import {addressField} from './settings-schema.js';
import {buildSetupGuides} from './setup-guides.js';

const MAX_ID_LENGTH = 256;
const ID_HELP = 'Name the connection by the id mcp_get shows.';

const settingsMutex = new Mutex();
const emptyInput = z.strictObject({});

function toConnectionRow({id, client, redirectUri, connectedAt, usedAt}) {
  return {
    id,
    clientName: toClientName(client.client_name),
    redirectTarget: describeRedirect(redirectUri).redirectTarget,
    connectedAt,
    usedAt,
  };
}

async function readMcpStatus() {
  const {isEnabled, address, isCoolifyIncluded} = await settings.get('mcp');
  const endpoint = isEnabled ? `${address}${MCP_PATH}` : null;
  return {
    isEnabled,
    address,
    isCoolifyIncluded,
    endpoint,
    setupGuides: isEnabled ? buildSetupGuides(endpoint) : [],
    connections: (await connections.list()).map(toConnectionRow),
  };
}

export const mcpOperations = Object.freeze({
  get: defineOperation({
    name: 'mcp_get',
    description:
      "Read whether AI tools can connect to this panel over MCP, the address they use, whether Coolify's own tools are included, how to set each tool up and which tools are connected.",
    input: emptyInput,
    isReadOnly: true,
    run: async () => succeed('', await readMcpStatus()),
  }),

  enable: defineOperation({
    name: 'mcp_enable',
    description:
      'Let AI tools connect to this panel over MCP at the given panel address. Changing the address disconnects every connected tool.',
    input: z.strictObject({
      address: addressField.describe(
        'The address the panel is opened at, such as https://panel.example.com.',
      ),
    }),
    run: ({address}) =>
      runLimited(settingsMutex, async () => {
        const {isEnabled: wasEnabled, address: savedAddress} =
          await settings.get('mcp');
        await patchSettings({mcp: {isEnabled: true, address}});
        if (savedAddress !== address) {
          await connections.clear();
        }
        return succeed(
          wasEnabled ? 'Address saved.' : 'MCP is on.',
          await readMcpStatus(),
        );
      }),
  }),

  disable: defineOperation({
    name: 'mcp_disable',
    description:
      'Turn MCP off and disconnect every connected tool, the one that calls this included.',
    input: emptyInput,
    run: () =>
      runLimited(settingsMutex, async () => {
        await patchSettings({mcp: {isEnabled: false}});
        await connections.clear();
        return succeed('MCP is off.', await readMcpStatus());
      }),
  }),

  coolifySave: defineOperation({
    name: 'mcp_coolify_save',
    description:
      "Choose whether connected tools also get everything Coolify's own MCP server offers, through this connection. It works while the MCP server is on in Coolify, and the saved API token decides what the tools can do there. A tool sees the change when it reads the tool list again.",
    input: z.strictObject({isIncluded: z.boolean()}),
    run: ({isIncluded}) =>
      runLimited(settingsMutex, async () => {
        await patchSettings({mcp: {isCoolifyIncluded: isIncluded}});
        return succeed(
          isIncluded
            ? "Coolify's tools are included."
            : "Coolify's tools are left out.",
          await readMcpStatus(),
        );
      }),
  }),

  connectionDelete: defineOperation({
    name: 'mcp_connection_delete',
    description:
      'Disconnect one connected tool. It has to ask for access again before it can use the panel.',
    input: z.strictObject({
      id: z
        .string({error: ID_HELP})
        .min(1, {error: ID_HELP})
        .max(MAX_ID_LENGTH, {error: ID_HELP}),
    }),
    run: async ({id}) => {
      const connection = await connections.find(id);
      if (connection === undefined) {
        return refuse(
          'This tool is no longer connected.',
          await readMcpStatus(),
        );
      }
      await connections.remove(id);
      return succeed(
        `${toClientName(connection.client.client_name) || 'The tool'} is disconnected.`,
        await readMcpStatus(),
      );
    },
  }),
});
