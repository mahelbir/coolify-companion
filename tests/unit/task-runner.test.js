import {describe, expect, it, vi} from 'vitest';
import {defineTask} from '../../src/lib/tasks.js';
import {TaskRunner} from '../../src/plugins/tasks.js';

const tasks = [
  defineTask({name: 'first', run: async () => {}}),
  defineTask({name: 'second', run: async () => {}}),
];

describe('defineTask', () => {
  it('runs other work only while no run is going, and holds runs back meanwhile', async () => {
    const steps = [];
    let release;
    const task = defineTask({
      name: 'held',
      run: () => {
        steps.push('run');
        return new Promise(resolve => {
          release = resolve;
        });
      },
    });
    const run = task.trigger();
    await expect(task.runIfIdle(async () => 'work')).resolves.toBeNull();
    release();
    await run;
    let finishWork;
    const work = task.runIfIdle(
      () =>
        new Promise(resolve => {
          steps.push('work');
          finishWork = () => resolve('done');
        }),
    );
    const queued = task.trigger();
    await vi.waitFor(() => expect(steps).toEqual(['run', 'work']));
    await new Promise(resolve => setImmediate(resolve));
    expect(steps).toEqual(['run', 'work']);
    finishWork();
    await expect(work).resolves.toBe('done');
    await vi.waitFor(() => expect(steps).toEqual(['run', 'work', 'run']));
    release();
    await queued;
  });
});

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
