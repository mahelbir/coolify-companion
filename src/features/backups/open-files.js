import {spawn} from 'node:child_process';
import {open, rm} from 'node:fs/promises';
import * as path from 'node:path';
import {createInterface} from 'node:readline';
import {toInodeKey} from './file-walk.js';

const LSOF_ARGS = Object.freeze(['-w', '-n', '-P', '-F', 'fDi']);
const LSOF_TIMEOUT_MS = 5 * 60 * 1000;
const LSOF_PARTIAL_EXIT_CODE = 1;
const SELF_CHECK_FILE = 'open-file-check';

export function parseLsofLines(lines, keys = new Set()) {
  let device = null;
  let inode = null;
  const flush = () => {
    if (device !== null && inode !== null) {
      keys.add(`${device}:${inode}`);
    }
    device = null;
    inode = null;
  };
  for (const line of lines) {
    const field = line[0];
    const value = line.slice(1);
    if (field === 'p' || field === 'f') {
      flush();
    } else if (field === 'D' && /^0x[0-9a-f]+$/i.test(value)) {
      device = BigInt(value).toString();
    } else if (field === 'i' && /^\d+$/.test(value)) {
      inode = BigInt(value).toString();
    }
  }
  flush();
  return keys;
}

export function runLsof({command = 'lsof', timeoutMs = LSOF_TIMEOUT_MS} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, LSOF_ARGS, {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
    });
    const keys = new Set();
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      stderr = (stderr + chunk).slice(-2000);
    });
    const lines = [];
    const reader = createInterface({input: child.stdout});
    reader.on('line', line => {
      lines.push(line);
      if (lines.length >= 10000) {
        parseLsofLines(lines.splice(0), keys);
      }
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      parseLsofLines(lines, keys);
      if (signal !== null) {
        reject(new Error(`lsof stopped by ${signal}`));
      } else if (code !== 0 && code !== LSOF_PARTIAL_EXIT_CODE) {
        reject(new Error(`lsof failed (exit ${code}): ${stderr.trim()}`));
      } else {
        resolve(keys);
      }
    });
  });
}

export async function listOpenFilesChecked(listOpenFiles, workDir) {
  const probePath = path.join(workDir, SELF_CHECK_FILE);
  const handle = await open(probePath, 'w', 0o600);
  try {
    const probeStats = await handle.stat({bigint: true});
    const keys = await listOpenFiles();
    if (!keys.has(toInodeKey(probeStats))) {
      throw new Error(
        'The open file check cannot see a file this panel holds open.',
      );
    }
    return keys;
  } finally {
    await handle.close();
    await rm(probePath, {force: true});
  }
}
