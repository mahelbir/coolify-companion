import {readFile} from 'node:fs/promises';
import * as path from 'node:path';

export const SKIPPED_FILESYSTEMS = new Set([
  'autofs',
  'binfmt_misc',
  'bpf',
  'cgroup',
  'cgroup2',
  'configfs',
  'debugfs',
  'devpts',
  'devtmpfs',
  'efivarfs',
  'fuse.lxcfs',
  'fusectl',
  'hugetlbfs',
  'mqueue',
  'nsfs',
  'overlay',
  'proc',
  'pstore',
  'rpc_pipefs',
  'securityfs',
  'selinuxfs',
  'squashfs',
  'sysfs',
  'tracefs',
]);
const HOST_MOUNT_INFO = '/proc/1/mountinfo';

function unescapeMountPath(value) {
  return value.replace(/\\([0-7]{3})/g, (match, octal) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}

export function parseMountInfo(text) {
  const mounts = new Map();
  for (const line of text.split('\n')) {
    const separator = line.indexOf(' - ');
    if (separator === -1) {
      continue;
    }
    const fields = line.slice(0, separator).split(' ');
    const [fsType] = line.slice(separator + 3).split(' ');
    if (fields.length < 5 || !fsType) {
      continue;
    }
    mounts.set(unescapeMountPath(fields[4]), fsType);
  }
  return mounts;
}

export function createMountTable(mounts) {
  return {
    typeAt(hostPath) {
      let current = path.posix.resolve('/', hostPath);
      while (true) {
        if (mounts.has(current)) {
          return mounts.get(current);
        }
        if (current === '/') {
          return null;
        }
        current = path.posix.dirname(current);
      }
    },
    mountTypeOf(hostPath) {
      return mounts.get(hostPath) ?? null;
    },
  };
}

export function isSkippedFilesystem(fsType) {
  return fsType !== null && SKIPPED_FILESYSTEMS.has(fsType);
}

export async function readHostMountTable(fsRoot) {
  const text = await readFile(path.join(fsRoot, HOST_MOUNT_INFO), 'utf8');
  return createMountTable(parseMountInfo(text));
}
