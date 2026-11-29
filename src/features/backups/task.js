import ms from 'ms';
import {createLogger} from '../../lib/logger.js';
import {defineTask} from '../../lib/tasks.js';
import {HOLD_MS} from './hold.js';
import {getBackupsRunner} from './runtime.js';

const logger = createLogger('backups');

export const backupsTask = defineTask({
  name: 'backups',
  run: async options => {
    const result = await getBackupsRunner().run(options);
    if (result.hasGap) {
      logger.warn(
        `Run gap or clock change, deletions held for ${ms(HOLD_MS, {long: true})}`,
      );
    }
    for (const error of result.errors) {
      logger.error(error);
    }
    return result;
  },
});
