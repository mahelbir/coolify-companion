import {PassThrough} from 'node:stream';
import {text} from 'node:stream/consumers';
import {finished} from 'node:stream/promises';
import Docker from 'dockerode';
import {delay, groupBy, orderBy, uniq, withTimeout} from 'es-toolkit';
import {StatusCodes} from 'http-status-codes';

const DEFAULT_EXEC_TIMEOUT_MS = 60000;
const EXIT_POLL_ATTEMPTS = 20;
const EXIT_POLL_DELAY_MS = 50;

export const Label = Object.freeze({
  PROJECT: 'com.docker.compose.project',
  SERVICE: 'com.docker.compose.service',
  IS_MANAGED: 'coolify.managed',
  PROJECT_NAME: 'coolify.projectName',
  RESOURCE_NAME: 'coolify.resourceName',
  ENVIRONMENT_NAME: 'coolify.environmentName',
  TYPE: 'coolify.type',
  IS_PANEL: 'coolify-companion.panel',
});

export const docker = new Docker();

function toCoolifyContainer(container) {
  const labels = container.Labels ?? {};
  const project = labels[Label.PROJECT] ?? '';
  const service = labels[Label.SERVICE] ?? '';
  return {
    id: container.Id,
    name: (container.Names?.[0] ?? '').replace(/^\//, ''),
    image: container.Image,
    imageId: container.ImageID,
    state: container.State,
    status: container.Status,
    project,
    service,
    projectName: labels[Label.PROJECT_NAME] ?? '',
    resourceName: labels[Label.RESOURCE_NAME] || service,
    environmentName: labels[Label.ENVIRONMENT_NAME] ?? '',
    type: labels[Label.TYPE] ?? '',
    isPanel: labels[Label.IS_PANEL] === 'true',
    mounts: container.Mounts ?? [],
    labels,
  };
}

export async function listCoolifyContainers({isAll = false} = {}) {
  const containers = await docker.listContainers({
    all: isAll,
    filters: {label: [`${Label.IS_MANAGED}=true`]},
  });
  return orderBy(
    containers
      .map(toCoolifyContainer)
      .filter(({project, service}) => project !== '' && service !== ''),
    ['projectName', 'environmentName', 'resourceName', 'service'],
    ['asc', 'asc', 'asc', 'asc'],
  );
}

export function groupResources(containers) {
  return Object.entries(groupBy(containers, ({project}) => project)).map(
    ([project, group]) => {
      const named =
        group.find(container => container.labels?.[Label.RESOURCE_NAME]) ??
        group[0];
      const serviceNames = uniq(group.map(container => container.service));
      const isNamedByService =
        serviceNames.length === 1 && serviceNames[0] === named.resourceName;
      return {
        key: project,
        project,
        projectName: named.projectName,
        environmentName: named.environmentName,
        resourceName: named.resourceName,
        serviceNames,
        serviceLabel: isNamedByService ? '' : serviceNames.join(', '),
        containers: group,
      };
    },
  );
}

export async function inspectNetwork(name) {
  try {
    return await docker.getNetwork(name).inspect();
  } catch (error) {
    if (error.statusCode === StatusCodes.NOT_FOUND) {
      return null;
    }
    throw error;
  }
}

export async function inspectContainer(nameOrId) {
  try {
    return await docker.getContainer(nameOrId).inspect();
  } catch (error) {
    if (error.statusCode === StatusCodes.NOT_FOUND) {
      return null;
    }
    throw error;
  }
}

async function runExec(id, cmd) {
  const exec = await docker.getContainer(id).exec({
    Cmd: cmd,
    AttachStdout: true,
    AttachStderr: true,
  });
  const stream = await exec.start({hijack: true, stdin: false});
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  docker.modem.demuxStream(stream, stdout, stderr);
  const output = Promise.all([text(stdout), text(stderr)]);
  await finished(stream);
  stdout.end();
  stderr.end();
  const [[out, err], exitCode] = await Promise.all([
    output,
    waitForExitCode(exec),
  ]);
  return {exitCode, stdout: out, stderr: err};
}

export async function waitForExitCode(
  exec,
  {attempts = EXIT_POLL_ATTEMPTS, delayMs = EXIT_POLL_DELAY_MS} = {},
) {
  for (let attempt = 1; ; attempt++) {
    const {Running: isRunning, ExitCode: exitCode} = await exec.inspect();
    if (!isRunning || attempt >= attempts) {
      return exitCode;
    }
    await delay(delayMs);
  }
}

export function execInContainer(
  id,
  cmd,
  {timeoutMs = DEFAULT_EXEC_TIMEOUT_MS} = {},
) {
  return withTimeout(() => runExec(id, cmd), timeoutMs);
}
