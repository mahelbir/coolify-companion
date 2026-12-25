import {
  isJSONRPCResultResponse,
  ProtocolError,
  ProtocolErrorCode,
} from '@modelcontextprotocol/server';
import {attempt, isPlainObject, isString, omit} from 'es-toolkit';
import ms from 'ms';
import {CoolifyError, postToCoolify} from '../../lib/coolify.js';
import {TOOL_CALL_METHOD} from '../../lib/operation-tools.js';
import {settings} from '../../lib/settings.js';

const COOLIFY_MCP_PATH = '/mcp';
const TOOL_CALL_TIMEOUT_MS = ms('5m');
const READ_TIMEOUT_MS = ms('10s');
const INTRODUCTION_REQUEST = Object.freeze({
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: {name: 'coolify-companion', version: '1.0.0'},
  },
});
const ENVELOPE = Object.freeze({jsonrpc: '2.0', id: 1});
const EVENT_PATTERN = /^data:(.*)$/gm;

function readAnswer(text) {
  const events = [...text.matchAll(EVENT_PATTERN)].map(([, event]) => event);
  const messages = (events.length > 0 ? events : [text])
    .map(message => attempt(() => JSON.parse(message))[1])
    .filter(isPlainObject);
  return (
    messages.find(({result, error}) => result || error) ?? messages.at(0) ?? {}
  );
}

function toSendableResult(result) {
  const sendableResult = isPlainObject(result?._meta ?? {})
    ? result
    : omit(result, ['_meta']);
  return isJSONRPCResultResponse({...ENVELOPE, result: sendableResult})
    ? sendableResult
    : null;
}

function toUnavailableError(message, cause) {
  return Object.assign(
    new ProtocolError(
      ProtocolErrorCode.InternalError,
      `Coolify's MCP server is not available. ${message}`,
    ),
    {cause},
  );
}

async function post({method, params}) {
  try {
    return await postToCoolify(
      COOLIFY_MCP_PATH,
      {...ENVELOPE, method, params},
      {
        accept: 'application/json, text/event-stream',
        timeoutMs:
          method === TOOL_CALL_METHOD ? TOOL_CALL_TIMEOUT_MS : READ_TIMEOUT_MS,
      },
    );
  } catch (error) {
    throw toUnavailableError(
      error instanceof CoolifyError
        ? error.message
        : 'It did not answer. The request may still have run.',
      error,
    );
  }
}

async function requestCoolify(request) {
  const {status, text} = await post(request);
  const {result, error, message} = readAnswer(text);
  if (Number.isInteger(error?.code) && isString(error.message)) {
    throw new ProtocolError(error.code, error.message, error.data);
  }
  const sendableResult = toSendableResult(result);
  if (sendableResult === null) {
    const reason = isString(message) && message !== '' ? `: ${message}` : '.';
    throw toUnavailableError(`It answered with HTTP ${status}${reason}`);
  }
  return sendableResult;
}

export async function openCoolifyUpstream() {
  const {isCoolifyIncluded} = await settings.get('mcp');
  return isCoolifyIncluded
    ? {introduction: INTRODUCTION_REQUEST, request: requestCoolify}
    : null;
}
