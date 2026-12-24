import {describe, expect, it} from 'vitest';
import {createFirewallOperations} from '../../src/features/firewall/operations.js';
import {OutcomeStatus} from '../../src/lib/operations.js';

function createFakes(outcome) {
  const calls = [];
  const operations = createFirewallOperations({
    addRule: async rule => {
      calls.push(rule);
      return outcome;
    },
    deleteRules: async rules => {
      calls.push(rules);
      return outcome;
    },
  });
  return {operations, calls};
}

describe('firewall_rule_add', () => {
  it('reports a refused rule as refused', async () => {
    const {operations} = createFakes({
      type: 'error',
      message: 'Refused: covers SSH.',
      shouldRefresh: false,
    });
    const outcome = await operations.ruleAdd.execute({
      action: 'deny',
      port: '22',
      protocol: 'tcp',
    });
    expect(outcome).toEqual({
      status: OutcomeStatus.REFUSED,
      message: 'Refused: covers SSH.',
      details: {shouldRefresh: false},
    });
  });

  it('refuses a field it does not know instead of opening a port to everyone', async () => {
    const {operations, calls} = createFakes();
    const outcome = await operations.ruleAdd.execute({
      action: 'allow',
      port: '5432',
      protocol: 'tcp',
      from: '10.0.0.5',
    });
    expect(outcome).toMatchObject({
      status: OutcomeStatus.INVALID,
      message: 'Unrecognized key: "from"',
    });
    expect(calls).toEqual([]);
  });

  it('never reaches UFW with a port it cannot read', async () => {
    const {operations, calls} = createFakes();
    const outcome = await operations.ruleAdd.execute({
      action: 'allow',
      port: '22 --dry-run',
      protocol: 'tcp',
    });
    expect(outcome).toMatchObject({
      status: OutcomeStatus.INVALID,
      message: 'Enter a port, a range like 5000:5010 or a list like 80,443.',
    });
    expect(calls).toEqual([]);
  });
});

describe('firewall_rules_delete', () => {
  it('passes the rules on by number and signature', async () => {
    const {operations, calls} = createFakes({
      type: 'success',
      message: 'Rule 2 deleted.',
      shouldRefresh: true,
    });
    const rules = [{number: 2, signature: '5432/tcp ALLOW FWD Anywhere'}];
    const outcome = await operations.rulesDelete.execute({rules});
    expect(outcome).toMatchObject({
      status: OutcomeStatus.SUCCESS,
      message: 'Rule 2 deleted.',
    });
    expect(calls).toEqual([rules]);
  });

  it('asks for a rule when none is named', async () => {
    const {operations, calls} = createFakes();
    expect(await operations.rulesDelete.execute({rules: []})).toMatchObject({
      status: OutcomeStatus.INVALID,
      message: 'Select at least one rule.',
    });
    expect(calls).toEqual([]);
  });
});
