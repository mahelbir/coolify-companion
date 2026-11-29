import * as path from 'node:path';
import {uniq} from 'es-toolkit';
import {toPort} from './ports.js';

export const DEFAULT_SSH_PORT = 22;
export const SSHD_CONFIG_PATH = '/etc/ssh/sshd_config';
const SSHD_CONFIG_DIR = '/etc/ssh';
const MAX_INCLUDE_DEPTH = 8;
const MAX_CONFIG_FILES = 64;
const DIRECTIVE_PATTERN = /^(\S+?)(?:\s*=\s*|\s+)(.*)$/;
const BRACKETED_LISTEN_PATTERN = /^\[[^\]]+\]:(\d+)$/;
const PLAIN_LISTEN_PATTERN = /^[^:[\]]+:(\d+)$/;

function splitArguments(text) {
  return (text.match(/"[^"]*"|\S+/g) ?? []).map(item =>
    item.replace(/^"(.*)"$/, '$1'),
  );
}

function toListenPort(address) {
  const match =
    BRACKETED_LISTEN_PATTERN.exec(address) ??
    PLAIN_LISTEN_PATTERN.exec(address);
  return match ? toPort(match[1]) : null;
}

export function parseSshdConfig(text) {
  const result = {ports: [], listenAddresses: [], includes: []};
  for (const rawLine of (text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }
    const match = DIRECTIVE_PATTERN.exec(line);
    if (!match) {
      continue;
    }
    const keyword = match[1].toLowerCase();
    const args = splitArguments(match[2]);
    if (keyword === 'port') {
      const port = toPort(args[0]);
      if (port !== null) {
        result.ports.push(port);
      }
    } else if (keyword === 'listenaddress' && args[0]) {
      result.listenAddresses.push({
        address: args[0],
        port: toListenPort(args[0]),
      });
    } else if (keyword === 'include') {
      result.includes.push(...args);
    }
  }
  return result;
}

export function resolveSshPorts(parsedFiles) {
  const ports = parsedFiles.flatMap(file => file.ports);
  const listens = parsedFiles.flatMap(file => file.listenAddresses);
  const listenPorts = listens
    .map(listen => listen.port)
    .filter(port => port !== null);
  const hasBareListen = listens.some(listen => listen.port === null);
  const resolved = [...ports, ...listenPorts];
  if (ports.length === 0 && (listens.length === 0 || hasBareListen)) {
    resolved.push(DEFAULT_SSH_PORT);
  }
  return uniq(resolved).sort((left, right) => left - right);
}

function toIncludePattern(pattern) {
  const absolute = path.posix.isAbsolute(pattern)
    ? pattern
    : path.posix.join(SSHD_CONFIG_DIR, pattern);
  return path.posix.resolve('/', absolute);
}

export async function detectSshPorts({readFile, expandGlob}) {
  const visited = new Set();
  const parsedFiles = [];
  const errors = [];

  async function visit(hostPath, depth) {
    const normalized = path.posix.resolve('/', hostPath);
    if (visited.has(normalized) || visited.size >= MAX_CONFIG_FILES) {
      return;
    }
    visited.add(normalized);
    let text;
    try {
      text = await readFile(normalized);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        errors.push(`${normalized}: ${error.message}`);
      }
      return;
    }
    const parsed = parseSshdConfig(text);
    parsedFiles.push(parsed);
    if (depth >= MAX_INCLUDE_DEPTH) {
      return;
    }
    const expanded = await Promise.all(
      parsed.includes.map(async pattern => {
        try {
          return await expandGlob(toIncludePattern(pattern));
        } catch (error) {
          errors.push(`${pattern}: ${error.message}`);
          return [];
        }
      }),
    );
    await Promise.all(
      expanded.flatMap(matches =>
        [...matches].sort().map(match => visit(match, depth + 1)),
      ),
    );
  }

  await visit(SSHD_CONFIG_PATH, 0);
  return {ports: resolveSshPorts(parsedFiles), errors};
}
