import {Mutex} from 'es-toolkit';

export const TASK_INTERVAL_MS = 60000;

export function defineTask({name, run}) {
  const mutex = new Mutex();
  async function runLocked(work) {
    await mutex.acquire();
    try {
      return await work();
    } finally {
      mutex.release();
    }
  }
  return {
    name,
    get isRunning() {
      return mutex.isLocked;
    },
    trigger(...args) {
      return runLocked(() => run(...args));
    },
    async runIfIdle(work) {
      return mutex.isLocked ? null : runLocked(work);
    },
  };
}
