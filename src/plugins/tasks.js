import {BackgroundJob, BackgroundJobRunner} from 'background-job';
import fp from 'fastify-plugin';
import {config} from '../config/index.js';
import {scheduledTasks} from '../features/tasks.js';
import {TASK_INTERVAL_MS} from '../lib/tasks.js';

class TaskJob extends BackgroundJob {
  init({task, log}) {
    this._task = task;
    this._log = log;
  }

  async execute() {
    try {
      await this._task.trigger();
    } catch (error) {
      this._log.error({err: error}, `Task "${this._task.name}" failed`);
    }
  }
}

export class TaskRunner extends BackgroundJobRunner {
  constructor({log, tasks = scheduledTasks}) {
    super('tasks');
    this._log = log;
    this._tasks = tasks;
    this._isClosing = false;
  }

  close() {
    this._isClosing = true;
    for (const task of this._tasks) {
      this.disableJob(task.name);
    }
  }

  async getExecutableJobs() {
    if (this._isClosing) {
      return [];
    }
    return this._tasks.map(task => ({
      id: task.name,
      jobClass: TaskJob,
      initParams: {task, log: this._log},
      delayMs: TASK_INTERVAL_MS,
      isFixedDelay: false,
    }));
  }
}

export default fp(
  async function tasksPlugin(fastify) {
    if (config.isTest) {
      return;
    }
    const runner = new TaskRunner({log: fastify.log});
    fastify.addHook('onReady', async () => {
      runner
        .executeJobs()
        .catch(error => fastify.log.error({err: error}, 'Task runner crashed'));
    });
    fastify.addHook('preClose', async () => runner.close());
  },
  {name: 'tasks'},
);
