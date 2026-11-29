import {describe, expect, it} from 'vitest';
import {defineTask} from '../../src/lib/tasks.js';
import {TaskRunner} from '../../src/plugins/tasks.js';

const tasks = [
  defineTask({name: 'first', run: async () => {}}),
  defineTask({name: 'second', run: async () => {}}),
];

describe('TaskRunner', () => {
  it('lists every scheduled task while open', async () => {
    const runner = new TaskRunner({log: console, tasks});
    const jobs = await runner.getExecutableJobs();
    expect(jobs.map(({id}) => id)).toEqual(['first', 'second']);
  });

  it('lists no task and disables the running ones once closing', async () => {
    const runner = new TaskRunner({log: console, tasks});
    runner.enabledJobs = {first: true, second: true};
    runner.close();
    expect(await runner.getExecutableJobs()).toEqual([]);
    expect(runner.isJobEnabled('first')).toBe(false);
    expect(runner.isJobEnabled('second')).toBe(false);
  });
});
