import {defineTask} from '../../lib/tasks.js';
import {updateChecker} from './service.js';

export const updatesTask = defineTask({
  name: 'updates',
  run: () => updateChecker.runScheduled(),
});
