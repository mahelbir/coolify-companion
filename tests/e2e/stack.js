import {execFileSync} from 'node:child_process';
import * as path from 'node:path';

const E2E_DIR = import.meta.dirname;
const COMPOSE_FILE = path.join(E2E_DIR, 'compose.yaml');
const APP_FIXTURE_DIR = path.join(E2E_DIR, 'fixtures', 'app');
const PROJECT = 'companion-e2e';
const STACK_LABEL = PROJECT;
const HELPER_IMAGE = 'busybox:1.37.0';
const PORTS = Object.freeze({
  panel: 7790,
  openPanel: 7791,
  coolifyApi: 7792,
  registry: 7793,
});
const APP_IMAGE = `localhost:${PORTS.registry}/e2e/app`;
const STABLE_IMAGE = `${APP_IMAGE}:stable`;
const PINNED_IMAGE = `${APP_IMAGE}:v1`;
const BUILDER_UUID = 'e2eblogbuilder';
const LOCAL_IMAGE = `${BUILDER_UUID}:latest`;
const COOLIFY_API_URL = `http://127.0.0.1:${PORTS.coolifyApi}`;
const WAIT_TIMEOUT_SECONDS = 300;
const HOST_DATA_PATH = '/data';

let isHostDataMountpointMade = false;

export const PASSWORD = 'e2eLoginPassword0123456789abcdef';
export const API_TOKEN = 'e2e-coolify-token';
export const PANEL_URL = `http://127.0.0.1:${PORTS.panel}`;
export const OPEN_PANEL_URL = `http://127.0.0.1:${PORTS.openPanel}`;
export const SESSION_FILE = path.join(
  E2E_DIR,
  '..',
  '..',
  'test-results',
  'e2e-session.json',
);

const COMPOSE_ENV = Object.freeze({
  E2E_PASSWORD: PASSWORD,
  E2E_API_TOKEN: API_TOKEN,
  E2E_PANEL_PORT: String(PORTS.panel),
  E2E_OPEN_PANEL_PORT: String(PORTS.openPanel),
  E2E_COOLIFY_API_PORT: String(PORTS.coolifyApi),
  E2E_REGISTRY_PORT: String(PORTS.registry),
  E2E_UFW_MANAGER_IMAGE: `${PROJECT}/fake-ufw-manager`,
});

function toMetricsResource(index) {
  const name = `metrics-${String(index + 1).padStart(2, '0')}`;
  return {
    uuid: `e2e${name.replace('-', '')}`,
    service: 'app',
    project: 'Analytics',
    environment: 'production',
    name,
    type: 'application',
    image: PINNED_IMAGE,
  };
}

export const RESOURCES = Object.freeze([
  {
    uuid: 'e2estorefront',
    service: 'web',
    project: 'Shop',
    environment: 'production',
    name: 'storefront',
    type: 'application',
    image: STABLE_IMAGE,
  },
  {
    uuid: 'e2eshopdb',
    service: 'postgres',
    project: 'Shop',
    environment: 'production',
    name: 'shop-db',
    type: 'database',
    image: PINNED_IMAGE,
    volume: {name: 'shopdb', target: '/var/lib/data'},
  },
  {
    uuid: 'e2estorefrontstaging',
    service: 'web',
    project: 'Shop',
    environment: 'staging',
    name: 'storefront-staging',
    type: 'application',
    image: PINNED_IMAGE,
  },
  {
    uuid: 'e2eblog',
    service: 'ghost',
    project: 'Blog',
    environment: 'production',
    name: 'blog',
    type: 'service',
    image: PINNED_IMAGE,
  },
  {
    uuid: 'e2eblog',
    service: 'mysql',
    project: 'Blog',
    environment: 'production',
    name: 'blog',
    type: 'service',
    image: PINNED_IMAGE,
  },
  {
    uuid: BUILDER_UUID,
    service: 'builder',
    project: 'Blog',
    environment: 'production',
    name: 'blog-builder',
    type: 'application',
    image: LOCAL_IMAGE,
  },
  ...Array.from({length: 6}, (_, index) => toMetricsResource(index)),
]);

function docker(args) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, ...COMPOSE_ENV},
  }).trim();
}

function compose(args) {
  return docker(['compose', '-p', PROJECT, '-f', COMPOSE_FILE, ...args]);
}

function toLines(output) {
  return [...new Set(output.split('\n').filter(Boolean))];
}

function buildAppImage(version, tags) {
  docker([
    'build',
    '--quiet',
    '--label',
    STACK_LABEL,
    '--build-arg',
    `VERSION=${version}`,
    ...tags.flatMap(tag => ['--tag', tag]),
    APP_FIXTURE_DIR,
  ]);
}

function pushImages(tags) {
  for (const tag of tags) {
    docker(['push', '--quiet', tag]);
  }
}

function toRunArgs(resource) {
  const labels = {
    [STACK_LABEL]: '',
    'coolify.managed': 'true',
    'com.docker.compose.project': resource.uuid,
    'com.docker.compose.service': resource.service,
    'coolify.projectName': resource.project,
    'coolify.environmentName': resource.environment,
    'coolify.resourceName': resource.name,
    'coolify.type': resource.type,
    'coolify.pullRequestId': '0',
  };
  const volumeArgs = resource.volume
    ? [
        '--volume',
        `${getVolumeName(resource.volume.name)}:${resource.volume.target}`,
      ]
    : [];
  return [
    'run',
    '--detach',
    '--init',
    '--network',
    'none',
    '--name',
    `${PROJECT}-${resource.uuid}-${resource.service}`,
    ...Object.entries(labels).flatMap(([key, value]) => [
      '--label',
      `${key}=${value}`,
    ]),
    ...volumeArgs,
    resource.image,
  ];
}

export function getVolumeName(name) {
  return `${PROJECT}_${name}`;
}

export function getVolumePath(name) {
  return docker([
    'volume',
    'inspect',
    '--format',
    '{{.Mountpoint}}',
    getVolumeName(name),
  ]);
}

export function listVolumeFiles(name) {
  const output = docker([
    'run',
    '--rm',
    '--network',
    'none',
    '--volume',
    `${getVolumeName(name)}:/volume:ro`,
    HELPER_IMAGE,
    'find',
    '/volume',
    '-type',
    'f',
  ]);
  return toLines(output).map(file => path.posix.relative('/volume', file));
}

export function readVolumeFileStart(name, file, length) {
  return docker([
    'run',
    '--rm',
    '--network',
    'none',
    '--volume',
    `${getVolumeName(name)}:/volume:ro`,
    HELPER_IMAGE,
    'head',
    '-c',
    String(length),
    path.posix.join('/volume', file),
  ]);
}

export async function readDeployments() {
  const response = await fetch(`${COOLIFY_API_URL}/e2e/deployments`);
  return response.json();
}

function hasHostPath(hostPath) {
  try {
    docker([
      'run',
      '--rm',
      '--volume',
      '/:/host:ro',
      HELPER_IMAGE,
      'test',
      '-e',
      path.posix.join('/host', hostPath),
    ]);
    return true;
  } catch {
    return false;
  }
}

function removeHostDataMountpoint() {
  if (!isHostDataMountpointMade) {
    return;
  }
  docker([
    'run',
    '--rm',
    '--volume',
    '/:/host',
    HELPER_IMAGE,
    'rmdir',
    path.posix.join('/host', HOST_DATA_PATH),
  ]);
  isHostDataMountpointMade = false;
}

export function stopStack() {
  const containers = toLines(
    docker(['ps', '--all', '--quiet', '--filter', `label=${STACK_LABEL}`]),
  );
  if (containers.length > 0) {
    docker(['rm', '--force', '--volumes', ...containers]);
  }
  compose([
    '--profile',
    'seed',
    'down',
    '--volumes',
    '--remove-orphans',
    '--timeout',
    '1',
  ]);
  const images = toLines(
    docker(['images', '--quiet', '--filter', `label=${STACK_LABEL}`]),
  );
  if (images.length > 0) {
    docker(['image', 'rm', '--force', ...images]);
  }
  removeHostDataMountpoint();
}

export function startStack() {
  stopStack();
  isHostDataMountpointMade = !hasHostPath(HOST_DATA_PATH);
  const waitArgs = [
    '--detach',
    '--wait',
    '--wait-timeout',
    String(WAIT_TIMEOUT_SECONDS),
    '--quiet-pull',
  ];
  compose(['up', ...waitArgs, 'registry']);
  buildAppImage('1', [PINNED_IMAGE, STABLE_IMAGE]);
  pushImages([PINNED_IMAGE, STABLE_IMAGE]);
  buildAppImage('local', [LOCAL_IMAGE]);
  compose(['run', '--rm', '--quiet-pull', 'seed']);
  compose(['up', '--build', ...waitArgs]);
  for (const resource of RESOURCES) {
    docker(toRunArgs(resource));
  }
  buildAppImage('2', [STABLE_IMAGE]);
  pushImages([STABLE_IMAGE]);
}
