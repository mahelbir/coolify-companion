import {mkdirSync, utimesSync, writeFileSync} from 'node:fs';
import * as path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const ORDER_COUNT = 50;
const SETTLED_AGE_MS = 2 * 60 * 60 * 1000;
const BACKUP_FILE =
  '/seed/host-data/coolify/backups/databases/shop-db/pg-dump-shop-db.dmp';

const database = new DatabaseSync('/seed/shopdb/app.db');
database.exec(
  'create table orders (id integer primary key, total integer not null)',
);
const insert = database.prepare('insert into orders (total) values (?)');
for (let index = 1; index <= ORDER_COUNT; index++) {
  insert.run(index * 10);
}
database.close();

mkdirSync(path.dirname(BACKUP_FILE), {recursive: true});
writeFileSync(BACKUP_FILE, 'e2e database dump\n');
const settledAt = new Date(Date.now() - SETTLED_AGE_MS);
utimesSync(BACKUP_FILE, settledAt, settledAt);
