import {Mutex} from 'es-toolkit';
import {runLimited} from './run-limited.js';

export const TASK_INTERVAL_MS = 60000;

export function defineTask({name, run}) {
  const mutex = new Mutex();
  return {
    name,
    get isRunning() {
      return mutex.isLocked;
    },
    trigger(...args) {
      return runLimited(mutex, () => run(...args));
    },
    async runIfIdle(work) {
      return mutex.isLocked ? null : runLimited(mutex, work);
    },
  };
}
