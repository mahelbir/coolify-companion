import {execFile} from 'node:child_process';
import {realpath} from 'node:fs/promises';
import * as path from 'node:path';
import {promisify} from 'node:util';
import isInsideContainer from 'is-inside-container';

const IS_CONTAINER = isInsideContainer();
export const HOST_ROOT = IS_CONTAINER ? '/host' : '/';

const REALPATH_TIMEOUT_MS = 10000;
const REALPATH_ENV = Object.freeze({
  PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  LC_ALL: 'C',
});
const MISSING_PATH = /No such file or directory/;
const execFileAsync = promisify(execFile);

export function toHostPath(hostPath) {
  return path.join(HOST_ROOT, hostPath);
}

export function fromHostPath(localPath) {
  return path.join('/', path.relative(HOST_ROOT, localPath));
}

async function realpathInChroot(fsRoot, hostPath, chrootCommand) {
  try {
    const {stdout} = await execFileAsync(
      chrootCommand,
      [fsRoot, 'realpath', '--', hostPath],
      {encoding: 'utf8', env: REALPATH_ENV, timeout: REALPATH_TIMEOUT_MS},
    );
    return stdout.replace(/\n$/, '');
  } catch (error) {
    if (MISSING_PATH.test(String(error.stderr ?? ''))) {
      return null;
    }
    throw new Error(
      `Cannot resolve ${hostPath} on the host: ${String(error.stderr || error.message).trim()}`,
      {cause: error},
    );
  }
}

async function realpathUnderRoot(fsRoot, hostPath) {
  const [realRoot, real] = await Promise.all([
    realpath(fsRoot),
    realpath(path.join(fsRoot, hostPath)).catch(error => {
      if (error.code === 'ENOENT') {
        return null;
      }
      throw error;
    }),
  ]);
  if (real === null) {
    return null;
  }
  const relative = path.relative(realRoot, real);
  if (relative === '..' || relative.startsWith(`..${path.sep}`)) {
    throw new Error(`${hostPath} leads outside the host root`);
  }
  return path.posix.join('/', ...relative.split(path.sep));
}

export async function resolveHostPath(
  hostPath,
  {
    fsRoot = HOST_ROOT,
    isChroot = IS_CONTAINER && fsRoot === HOST_ROOT,
    chrootCommand = 'chroot',
  } = {},
) {
  const target = path.posix.resolve('/', String(hostPath));
  const missing = [];
  let existing = target;
  while (true) {
    const real = isChroot
      ? await realpathInChroot(fsRoot, existing, chrootCommand)
      : await realpathUnderRoot(fsRoot, existing);
    if (real !== null) {
      if (!path.posix.isAbsolute(real) || path.posix.normalize(real) !== real) {
        throw new Error(`${hostPath} resolved to an invalid path`);
      }
      return path.posix.join(real, ...missing);
    }
    if (existing === '/') {
      throw new Error(`Cannot resolve ${hostPath} on the host`);
    }
    missing.unshift(path.posix.basename(existing));
    existing = path.posix.dirname(existing);
  }
}
