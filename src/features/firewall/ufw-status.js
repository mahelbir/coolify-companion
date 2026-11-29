import {isIP} from 'node:net';
import {parsePortSpec} from './ports.js';

export const UfwStatus = Object.freeze({
  ACTIVE: 'active',
  INACTIVE: 'inactive',
  UNKNOWN: 'unknown',
});

const STATUS_PATTERN = /^Status:\s*(active|inactive)\b/im;
const RULE_PATTERN =
  /^\[\s*(\d+)\]\s+(.+?)\s+(ALLOW|DENY|REJECT|LIMIT)(?:\s+(IN|OUT|FWD))?\s+(.+?)\s*$/;
const MARKER_PATTERN = /\s*\((v6|out|log|log-all)\)/g;
const INTERFACE_PATTERN = /\s+on\s+(\S+)$/;
const PORT_PATTERN = /^(?:(\S+)\s+)?(\d[\d,:]*)(?:\/(\w+))?$/;
const PROTOCOL_ONLY_PATTERN = /^(\S+)\/([a-z]+)$/;
const ADDRESS_APP_PATTERN = /^(\S+)\s+(.+)$/;
const COMMENT_SEPARATOR = ' # ';
const ANYWHERE = 'Anywhere';

export function isAddressOrCidr(value) {
  const [address, prefix, ...rest] = value.split('/');
  const version = isIP(address);
  if (version === 0 || rest.length > 0) {
    return false;
  }
  if (prefix === undefined) {
    return true;
  }
  const maxPrefix = version === 4 ? 32 : 128;
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= maxPrefix;
}

function toAddress(value) {
  if (value === undefined || value === ANYWHERE) {
    return 'any';
  }
  return isAddressOrCidr(value) ? value : null;
}

function emptyEndpoint() {
  return {
    address: 'any',
    ports: null,
    portRanges: null,
    protocol: 'any',
    app: null,
    interface: null,
  };
}

function readMarkers(text) {
  const markers = new Set();
  const stripped = text
    .replace(MARKER_PATTERN, (match, marker) => {
      markers.add(marker);
      return '';
    })
    .trim();
  return {stripped, markers};
}

export function parseEndpoint(raw) {
  const {stripped, markers} = readMarkers(raw);
  const endpoint = emptyEndpoint();
  let text = stripped;
  const interfaceMatch = INTERFACE_PATTERN.exec(text);
  if (interfaceMatch) {
    endpoint.interface = interfaceMatch[1];
    text = text.slice(0, interfaceMatch.index).trim();
  }
  const portMatch = PORT_PATTERN.exec(text);
  const portAddress = portMatch ? toAddress(portMatch[1]) : null;
  if (portMatch && portAddress !== null && parsePortSpec(portMatch[2])) {
    endpoint.address = portAddress;
    endpoint.ports = portMatch[2];
    endpoint.portRanges = parsePortSpec(portMatch[2]);
    endpoint.protocol = portMatch[3] ?? 'any';
    return {endpoint, markers};
  }
  const protocolMatch = PROTOCOL_ONLY_PATTERN.exec(text);
  if (protocolMatch && toAddress(protocolMatch[1]) !== null) {
    endpoint.address = toAddress(protocolMatch[1]);
    endpoint.protocol = protocolMatch[2];
    return {endpoint, markers};
  }
  if (text === '' || toAddress(text) !== null) {
    endpoint.address = text === '' ? 'any' : toAddress(text);
    return {endpoint, markers};
  }
  const appMatch = ADDRESS_APP_PATTERN.exec(text);
  if (appMatch && toAddress(appMatch[1]) !== null) {
    endpoint.address = toAddress(appMatch[1]);
    endpoint.app = appMatch[2];
    return {endpoint, markers};
  }
  endpoint.app = text;
  return {endpoint, markers};
}

function splitComment(text) {
  const index = text.indexOf(COMMENT_SEPARATOR);
  if (index === -1) {
    return {from: text, comment: ''};
  }
  return {
    from: text.slice(0, index).trim(),
    comment: text.slice(index + COMMENT_SEPARATOR.length).trim(),
  };
}

export function toRuleSignature(line) {
  return line
    .replace(/^\[\s*\d+\]/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseRuleLine(line) {
  const match = RULE_PATTERN.exec(line.trimEnd());
  if (!match) {
    return null;
  }
  const [, number, toText, action, direction, rest] = match;
  const {from: fromText, comment} = splitComment(rest);
  const to = parseEndpoint(toText);
  const from = parseEndpoint(fromText);
  const isV6 = to.markers.has('v6') || from.markers.has('v6');
  return {
    number: Number(number),
    to: readMarkers(toText).stripped,
    from: readMarkers(fromText).stripped,
    action: action.toLowerCase(),
    direction: (direction ?? 'IN').toLowerCase(),
    isRoute: direction === 'FWD',
    isV6,
    isLogged: to.markers.has('log') || to.markers.has('log-all'),
    comment,
    destination: to.endpoint,
    source: from.endpoint,
    signature: toRuleSignature(line),
  };
}

export function parseUfwStatus(output) {
  const statusMatch = STATUS_PATTERN.exec(output ?? '');
  const status = statusMatch ? statusMatch[1] : UfwStatus.UNKNOWN;
  const rules = (output ?? '')
    .split(/\r?\n/)
    .map(parseRuleLine)
    .filter(rule => rule !== null);
  return {status, isActive: status === UfwStatus.ACTIVE, rules};
}
