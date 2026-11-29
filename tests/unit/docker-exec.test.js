import {describe, expect, it} from 'vitest';
import {waitForExitCode} from '../../src/lib/docker.js';

function fakeExec(states) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async inspect() {
      const state = states[Math.min(calls, states.length - 1)];
      calls++;
      return state;
    },
  };
}

const RUNNING = {Running: true, ExitCode: null};

describe('waitForExitCode', () => {
  it('returns the code at once when the exec has ended', async () => {
    const exec = fakeExec([{Running: false, ExitCode: 0}]);
    expect(await waitForExitCode(exec, {delayMs: 0})).toBe(0);
    expect(exec.calls).toBe(1);
  });

  it('polls until the exec stops running', async () => {
    const exec = fakeExec([RUNNING, RUNNING, {Running: false, ExitCode: 3}]);
    expect(await waitForExitCode(exec, {delayMs: 0})).toBe(3);
    expect(exec.calls).toBe(3);
  });

  it('gives up after the attempt limit', async () => {
    const exec = fakeExec([RUNNING]);
    expect(await waitForExitCode(exec, {attempts: 4, delayMs: 0})).toBe(null);
    expect(exec.calls).toBe(4);
  });
});
