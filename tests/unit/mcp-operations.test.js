import {beforeEach, describe, expect, it} from 'vitest';
import {mcpOperations} from '../../src/features/mcp/operations.js';
import {OutcomeStatus} from '../../src/lib/operations.js';

const ADDRESS = 'https://panel.example.com';

beforeEach(async () => {
  await mcpOperations.disable.execute();
});

describe('mcp_enable', () => {
  it('turns MCP on and gives the text each tool needs, without a secret', async () => {
    const {message, details} = await mcpOperations.enable.execute({
      address: ADDRESS,
    });
    expect(message).toBe('MCP is on.');
    expect(details).toMatchObject({
      isEnabled: true,
      address: ADDRESS,
      endpoint: `${ADDRESS}/mcp`,
      connections: [],
    });
    expect(details.setupGuides.map(({label}) => label)).toEqual([
      'Claude Code',
      'Codex',
      'Antigravity',
      'OpenCode',
      'Other',
    ]);
    const texts = Object.fromEntries(
      details.setupGuides.map(({id, text}) => [id, text]),
    );
    expect(texts['claude-code']).toBe(
      'claude mcp add --scope project --transport http coolify-companion https://panel.example.com/mcp',
    );
    expect(texts.codex).toBe(
      'codex mcp add coolify-companion --url https://panel.example.com/mcp',
    );
    expect(JSON.parse(texts.opencode)).toEqual({
      mcp: {
        servers: {
          'coolify-companion': {
            type: 'remote',
            url: 'https://panel.example.com/mcp',
          },
        },
      },
    });
    expect(JSON.parse(texts.antigravity)).toEqual({
      mcpServers: {
        'coolify-companion': {serverUrl: 'https://panel.example.com/mcp'},
      },
    });
    expect(JSON.parse(texts.other)).toEqual({
      mcpServers: {
        'coolify-companion': {
          type: 'http',
          url: 'https://panel.example.com/mcp',
        },
      },
    });
  });

  it.each([
    ['https://Panel.Example.com/settings?tab=1', 'https://panel.example.com'],
    ['https://panel.example.com:8443/', 'https://panel.example.com:8443'],
    ['http://localhost:7717', 'http://localhost:7717'],
    ['http://127.0.0.1:7717/settings', 'http://127.0.0.1:7717'],
    ['http://[::1]:7717', 'http://[::1]:7717'],
  ])('saves %s as %s', async (address, saved) => {
    const {details} = await mcpOperations.enable.execute({address});
    expect(details.address).toBe(saved);
  });

  it.each([
    ['', 'Enter the address you open this panel at'],
    ['panel.example.com', 'Enter the address you open this panel at'],
    ['ftp://panel.example.com', 'Enter the address you open this panel at'],
    [
      'https://user:pass@panel.example.com',
      'Enter the address you open this panel at',
    ],
    ['https://x;{echo,pwned};', 'Enter the address you open this panel at'],
    [
      'https://x`{echo,pwned}`.example',
      'Enter the address you open this panel at',
    ],
    ['http://panel.example.com', 'Only localhost works with http://'],
    ['http://localhost.evil.example', 'Only localhost works with http://'],
  ])('refuses %j', async (address, reason) => {
    const outcome = await mcpOperations.enable.execute({address});
    expect(outcome.status).toBe(OutcomeStatus.INVALID);
    expect(outcome.message).toContain(reason);
    expect((await mcpOperations.get.execute()).details.isEnabled).toBe(false);
  });
});

describe('mcp_disable', () => {
  it('turns MCP off and keeps the address for the next time', async () => {
    await mcpOperations.enable.execute({address: ADDRESS});
    const {message, details} = await mcpOperations.disable.execute();
    expect(message).toBe('MCP is off.');
    expect(details).toMatchObject({
      isEnabled: false,
      address: ADDRESS,
      endpoint: null,
      setupGuides: [],
    });
  });
});

describe('mcp_connection_delete', () => {
  it('refuses a tool that is not connected', async () => {
    const outcome = await mcpOperations.connectionDelete.execute({
      id: 'unknown',
    });
    expect(outcome.status).toBe(OutcomeStatus.REFUSED);
    expect(outcome.message).toBe('This tool is no longer connected.');
  });
});
