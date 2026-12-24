import {describe, expect, it} from 'vitest';
import {z} from 'zod';
import {
  defineOperation,
  OutcomeStatus,
  refuse,
  refuseInput,
  succeed,
} from '../../src/lib/operations.js';

function createGreeting(run) {
  return defineOperation({
    name: 'greeting_send',
    description: 'Send a greeting.',
    input: z.object({
      name: z.string({error: 'Name someone.'}).trim(),
      count: z.number().default(1),
    }),
    run,
  });
}

describe('defineOperation', () => {
  it('runs with the parsed input and its defaults', async () => {
    const operation = createGreeting(({name, count}) =>
      succeed(`Greeted ${name}.`, {count}),
    );
    expect(await operation.execute({name: ' Ada '})).toEqual({
      status: OutcomeStatus.SUCCESS,
      message: 'Greeted Ada.',
      details: {count: 1},
    });
  });

  it('answers bad input with its message and never runs', async () => {
    let runCount = 0;
    const operation = createGreeting(() => {
      runCount += 1;
      return succeed();
    });
    expect(await operation.execute()).toEqual({
      status: OutcomeStatus.INVALID,
      message: 'Name someone.',
      details: {field: 'name'},
    });
    expect(runCount).toBe(0);
  });

  it('tells a refusal from input that does not fit', async () => {
    const refused = createGreeting(() => refuse('Nobody is home.'));
    const unfit = createGreeting(() => refuseInput('Too long for the card.'));
    expect(await refused.execute({name: 'Ada'})).toMatchObject({
      status: OutcomeStatus.REFUSED,
      message: 'Nobody is home.',
    });
    expect(await unfit.execute({name: 'Ada'})).toMatchObject({
      status: OutcomeStatus.INVALID,
      message: 'Too long for the card.',
    });
  });

  it('writes unless it is marked as read-only', () => {
    expect(createGreeting(() => succeed()).isReadOnly).toBe(false);
  });
});
