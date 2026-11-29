import {Mutex} from 'es-toolkit';

export const TASK_INTERVAL_MS = 60000;

export function defineTask({name, run}) {
  const mutex = new Mutex();
  return {
    name,
    get isRunning() {
      return mutex.isLocked;
    },
    async trigger(...args) {
      await mutex.acquire();
      try {
        return await run(...args);
      } finally {
        mutex.release();
      }
    },
  };
}
