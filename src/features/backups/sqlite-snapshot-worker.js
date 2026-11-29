import {DatabaseSync} from 'node:sqlite';
import {parentPort, workerData} from 'node:worker_threads';

function withDatabase(filePath, options, use) {
  const database = new DatabaseSync(filePath, {readOnly: true, ...options});
  try {
    return use(database);
  } finally {
    database.close();
  }
}

const {source, target, busyTimeoutMs} = workerData;

withDatabase(source, {timeout: busyTimeoutMs}, database =>
  database.prepare('VACUUM INTO ?').run(target),
);
const rows = withDatabase(target, {}, database =>
  database.prepare('PRAGMA quick_check').all(),
);
parentPort.postMessage({
  quickCheck: rows.map(row => Object.values(row)[0]).join('; '),
});
