import * as path from 'node:path';
import {orderBy, uniqBy} from 'es-toolkit';
import {RULE_ACTIONS} from './rule-input.js';
import {parsePortSpec} from './ports.js';
import {isAddressOrCidr} from './ufw-status.js';

export const DEFAULT_TEMPLATES_DIR = '/usr/local/share/ufw-manager/templates';
export const TEMPLATES_DIR_ENV = 'UFW_TEMPLATES_DIR';
export const TemplateTree = Object.freeze({
  CUSTOM: 'custom',
  DEFAULT: 'default',
});
const TREE_ORDER = Object.freeze([TemplateTree.CUSTOM, TemplateTree.DEFAULT]);
const TEMPLATE_EXTENSION = '.tpl';
const MAX_TEMPLATE_DEPTH = 10;
const MAX_TEMPLATES = 100;
const MAX_TEMPLATE_BYTES = 4096;
const PLACEHOLDER_PATTERN = /^\$\d+$/;
const RULE_START_PATTERN = new RegExp(`^(?:${RULE_ACTIONS.join('|')}):`);
const TEMPLATE_NAME_PATTERN = /^[\w.@+-]{1,64}$/;
const TEMPLATE_PROTOCOLS = Object.freeze({tcp: 'tcp', udp: 'udp', both: 'any'});

function isPlaceholder(value) {
  return PLACEHOLDER_PATTERN.test(value);
}

function isTemplatePort(value) {
  return isPlaceholder(value) || parsePortSpec(value) !== null;
}

function isTemplateSource(value) {
  return isPlaceholder(value) || value === 'any' || isAddressOrCidr(value);
}

function readRuleLine(text) {
  return (
    text
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(line => RULE_START_PATTERN.test(line)) ?? null
  );
}

function splitPortAndSource(middle) {
  for (let index = 1; index < middle.length; index++) {
    const port = middle.slice(0, index).join(':');
    const source = middle.slice(index).join(':');
    if (isTemplatePort(port) && isTemplateSource(source)) {
      return {port, source};
    }
  }
  return null;
}

function toField(value) {
  return isPlaceholder(value) ? '' : value;
}

export function parseTemplateText(text) {
  const rule = readRuleLine(text ?? '');
  if (rule === null) {
    return null;
  }
  const parts = rule.split(':');
  if (parts.length < 4) {
    return null;
  }
  const action = parts[0];
  const protocolText = parts.at(-1);
  const split = splitPortAndSource(parts.slice(1, -1));
  const protocol = isPlaceholder(protocolText)
    ? ''
    : TEMPLATE_PROTOCOLS[protocolText];
  if (
    !RULE_ACTIONS.includes(action) ||
    split === null ||
    protocol === undefined
  ) {
    return null;
  }
  return {
    action,
    port: toField(split.port),
    source: toField(split.source),
    protocol,
    hasPlaceholders: [split.port, split.source, protocolText].some(
      isPlaceholder,
    ),
  };
}

export function toTemplatesDir(env) {
  const prefix = `${TEMPLATES_DIR_ENV}=`;
  const value = (env ?? []).find(item => item.startsWith(prefix));
  const dir = value?.slice(prefix.length).trim();
  return dir && path.posix.isAbsolute(dir)
    ? path.posix.resolve(dir)
    : DEFAULT_TEMPLATES_DIR;
}

export function buildFindTemplatesArgv(dir) {
  return [
    'find',
    ...TREE_ORDER.map(tree => path.posix.join(dir, tree)),
    '-maxdepth',
    String(MAX_TEMPLATE_DEPTH),
    '-type',
    'f',
    '-name',
    `*${TEMPLATE_EXTENSION}`,
  ];
}

export function pickTemplateFiles(dir, findOutput) {
  const picked = new Map();
  const paths = (findOutput ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.endsWith(TEMPLATE_EXTENSION))
    .sort();
  for (const tree of TREE_ORDER) {
    const prefix = `${path.posix.join(dir, tree)}/`;
    for (const filePath of paths) {
      if (!filePath.startsWith(prefix) || filePath.includes('/../')) {
        continue;
      }
      const name = path.posix.basename(filePath, TEMPLATE_EXTENSION);
      if (TEMPLATE_NAME_PATTERN.test(name) && !picked.has(name)) {
        picked.set(name, {name, tree, path: filePath});
      }
    }
  }
  return [...picked.values()]
    .sort((left, right) => left.name.localeCompare(right.name))
    .slice(0, MAX_TEMPLATES);
}

function toRuleKey({action, port, source, protocol}) {
  return [action, port, source, protocol].join(':');
}

export function dropAliasTemplates(templates) {
  const preferred = orderBy(
    templates,
    [
      template => template.tree === TemplateTree.CUSTOM,
      template => template.name.length,
      template => template.name,
    ],
    ['desc', 'desc', 'asc'],
  );
  return orderBy(
    uniqBy(preferred, toRuleKey),
    [template => template.name],
    ['asc'],
  );
}

export async function loadTemplates({exec, containerId, env}) {
  const dir = toTemplatesDir(env);
  const listing = await exec(containerId, buildFindTemplatesArgv(dir));
  const files = pickTemplateFiles(dir, listing.stdout);
  const loaded = await Promise.all(
    files.map(async file => {
      const result = await exec(containerId, ['cat', file.path]);
      if (result.exitCode !== 0) {
        return null;
      }
      const parsed = parseTemplateText(
        result.stdout.slice(0, MAX_TEMPLATE_BYTES),
      );
      return parsed && {name: file.name, tree: file.tree, ...parsed};
    }),
  );
  return dropAliasTemplates(loaded.filter(Boolean));
}
