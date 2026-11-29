import {readFile} from 'node:fs/promises';
import {toHostPath} from '../../lib/host-fs.js';

export const DOCKER_CONFIG_PATH = '/root/.docker/config.json';
const DOCKER_HUB = 'docker.io';
const DOCKER_HUB_ALIASES = new Set([
  'docker.io',
  'index.docker.io',
  'registry-1.docker.io',
]);

export function getRegistryHost(reference) {
  const [first, ...rest] = String(reference).split('/');
  const isHost =
    rest.length > 0 &&
    (first.includes('.') || first.includes(':') || first === 'localhost');
  return isHost ? first.toLowerCase() : DOCKER_HUB;
}

function normalizeHost(key) {
  const host = key
    .replace(/^[a-z]+:\/\//i, '')
    .split('/')[0]
    .toLowerCase();
  return DOCKER_HUB_ALIASES.has(host) ? DOCKER_HUB : host;
}

function decodeAuth(encoded) {
  const decoded = Buffer.from(String(encoded), 'base64').toString('utf8');
  const separator = decoded.indexOf(':');
  if (separator <= 0) {
    return null;
  }
  return {
    username: decoded.slice(0, separator),
    password: decoded.slice(separator + 1),
  };
}

export function findRegistryAuth(dockerConfig, reference) {
  const host = getRegistryHost(reference);
  const auths = dockerConfig?.auths ?? {};
  for (const [key, entry] of Object.entries(auths)) {
    if (normalizeHost(key) !== host || !entry?.auth) {
      continue;
    }
    const credentials = decodeAuth(entry.auth);
    if (credentials) {
      return {...credentials, serveraddress: key};
    }
  }
  return null;
}

export async function readDockerConfig(
  filePath = toHostPath(DOCKER_CONFIG_PATH),
) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}
