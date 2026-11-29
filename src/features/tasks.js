import {backupsTask} from './backups/task.js';
import {updatesTask} from './updates/task.js';

export const scheduledTasks = Object.freeze([updatesTask, backupsTask]);
