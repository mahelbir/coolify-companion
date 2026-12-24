const SERVER_NAME = 'coolify-companion';

function toJson(content) {
  return JSON.stringify(content, null, 2);
}

export function buildSetupGuides(endpoint) {
  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      hint: 'Run it in your project folder. Then open /mcp in Claude Code and sign in.',
      text: `claude mcp add --scope project --transport http ${SERVER_NAME} ${endpoint}`,
    },
    {
      id: 'codex',
      label: 'Codex',
      hint: 'Run it in a terminal. The browser opens for you to allow access.',
      text: `codex mcp add ${SERVER_NAME} --url ${endpoint}`,
    },
    {
      id: 'antigravity',
      label: 'Antigravity',
      hint: 'Add it to .agents/mcp_config.json in your project, then choose Authenticate next to the server.',
      text: toJson({mcpServers: {[SERVER_NAME]: {serverUrl: endpoint}}}),
    },
    {
      id: 'opencode',
      label: 'OpenCode',
      hint: `Add it to opencode.json, then run opencode mcp auth ${SERVER_NAME}.`,
      text: toJson({
        mcp: {servers: {[SERVER_NAME]: {type: 'remote', url: endpoint}}},
      }),
    },
    {
      id: 'other',
      label: 'Other',
      hint: 'Most tools take this form. In a form with separate fields, the type is Streamable HTTP and the sign-in is OAuth.',
      text: toJson({
        mcpServers: {[SERVER_NAME]: {type: 'http', url: endpoint}},
      }),
    },
  ];
}
