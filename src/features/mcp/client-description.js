import {isLoopbackAddress} from './settings-schema.js';

const MAX_NAME_LENGTH = 80;
const HIDDEN_CHARACTERS = /\p{C}/gu;
const WEB_PROTOCOLS = new Set(['http:', 'https:']);

export function toClientName(clientName = '') {
  return clientName
    .replace(HIDDEN_CHARACTERS, '')
    .trim()
    .slice(0, MAX_NAME_LENGTH);
}

export function describeRedirect(redirectUri) {
  const {protocol, host} = new URL(redirectUri);
  return {
    redirectTarget: WEB_PROTOCOLS.has(protocol) ? host : redirectUri,
    isRedirectLocal: protocol === 'http:' && isLoopbackAddress(redirectUri),
  };
}
