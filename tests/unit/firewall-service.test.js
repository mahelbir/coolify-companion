import {describe, expect, it} from 'vitest';
import {
  createFirewallService,
  describeExecResult,
} from '../../src/features/firewall/service.js';

const CONTAINER = {
  Id: 'ufw1',
  Image: 'mahelbir/ufw-manager:latest',
  State: 'running',
  Names: ['/ufw-manager'],
};

function statusOutput(lines) {
  return `Status: active\n\n     To    Action    From\n     --    ------    ----\n${lines.join('\n')}\n`;
}

function createFakes({
  rules,
  sshConfig = 'Port 22\n',
  containers = [CONTAINER],
}) {
  const state = {rules: [...rules], calls: []};
  const exec = async (id, argv) => {
    state.calls.push(argv);
    if (argv[1] === 'list') {
      return {exitCode: 0, stdout: statusOutput(state.rules), stderr: ''};
    }
    if (argv[2] === 'delete') {
      if (argv[3] === state.failingDelete) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `ERROR: Could not delete rule ${argv[3]}\n`,
        };
      }
      state.rules.splice(Number(argv[3]) - 1, 1);
      return {exitCode: 0, stdout: 'Rule deleted\n', stderr: ''};
    }
    if (argv.includes('9999')) {
      return {
        exitCode: 1,
        stdout: '-> ufw route allow\n',
        stderr: 'ERROR: Bad port\n',
      };
    }
    return {
      exitCode: 0,
      stdout: `-> ufw route ${argv.slice(1).join(' ')}\nRule added\n`,
      stderr: '',
    };
  };
  const service = createFirewallService({
    listContainers: async () => containers,
    inspectContainer: async () => ({Config: {Env: [], Image: CONTAINER.Image}}),
    exec,
    readHostFile: async filePath => {
      if (filePath !== '/etc/ssh/sshd_config') {
        throw Object.assign(new Error('missing'), {code: 'ENOENT'});
      }
      return sshConfig;
    },
    expandHostGlob: async () => [],
  });
  return {service, state};
}

const RULES = [
  '[ 1] 22/tcp                     ALLOW IN    Anywhere',
  '[ 2] 5432/tcp                   ALLOW FWD   10.0.0.0/24',
  '[ 3] 6379/tcp                   ALLOW FWD   10.0.0.5',
];

describe('deleteRules with one rule', () => {
  it('deletes when the number still points at the same rule', async () => {
    const {service, state} = createFakes({rules: RULES});
    const outcome = await service.deleteRules([
      {number: 2, signature: '5432/tcp ALLOW FWD 10.0.0.0/24'},
    ]);
    expect(outcome).toMatchObject({type: 'success', shouldRefresh: true});
    expect(state.calls.at(-1)).toEqual(['ufw', '--force', 'delete', '2']);
  });

  it('refuses when the rules shifted', async () => {
    const {service, state} = createFakes({rules: RULES});
    state.rules.splice(1, 1);
    const outcome = await service.deleteRules([
      {number: 2, signature: '5432/tcp ALLOW FWD 10.0.0.0/24'},
    ]);
    expect(outcome).toMatchObject({type: 'error', shouldRefresh: true});
    expect(outcome.message).toContain('changed');
    expect(state.calls.some(argv => argv[2] === 'delete')).toBe(false);
  });

  it('refuses a rule that covers SSH even when called directly', async () => {
    const {service, state} = createFakes({rules: RULES});
    const outcome = await service.deleteRules([
      {number: 1, signature: '22/tcp ALLOW IN Anywhere'},
    ]);
    expect(outcome.type).toBe('error');
    expect(outcome.message).toContain('locked');
    expect(state.calls.some(argv => argv[2] === 'delete')).toBe(false);
  });

  it('uses the SSH port from sshd_config', async () => {
    const {service} = createFakes({rules: RULES, sshConfig: 'Port 6379\n'});
    const block = await service.getRulesBlock();
    expect(block.sshPorts).toEqual([6379]);
    expect(block.firewall.rules.map(rule => rule.isLocked)).toEqual([
      false,
      false,
      true,
    ]);
  });
});

describe('deleteRules', () => {
  const SELECTED = [
    {number: 2, signature: '5432/tcp ALLOW FWD 10.0.0.0/24'},
    {number: 3, signature: '6379/tcp ALLOW FWD 10.0.0.5'},
  ];

  function deleteCalls(state) {
    return state.calls
      .filter(argv => argv[2] === 'delete')
      .map(argv => argv[3]);
  }

  it('deletes from the highest number down so numbers stay valid', async () => {
    const {service, state} = createFakes({rules: RULES});
    const outcome = await service.deleteRules([...SELECTED, SELECTED[0]]);
    expect(outcome).toMatchObject({
      type: 'success',
      message: '2 rules deleted.',
    });
    expect(deleteCalls(state)).toEqual(['3', '2']);
  });

  it('deletes nothing when one rule moved', async () => {
    const {service, state} = createFakes({rules: RULES});
    const outcome = await service.deleteRules([
      SELECTED[0],
      {number: 3, signature: '6379/tcp ALLOW FWD Anywhere'},
    ]);
    expect(outcome.type).toBe('error');
    expect(deleteCalls(state)).toEqual([]);
  });

  it('names every locked rule and deletes nothing', async () => {
    const {service, state} = createFakes({
      rules: RULES,
      sshConfig: 'Port 6379\nPort 5432\n',
    });
    const outcome = await service.deleteRules(SELECTED);
    expect(outcome.message).toMatch(
      /^Rules 2, 3 cover SSH \(.+\) and are locked\.$/,
    );
    expect(deleteCalls(state)).toEqual([]);
  });

  it('reports how far it got when UFW fails midway', async () => {
    const {service, state} = createFakes({rules: RULES});
    state.failingDelete = '2';
    const outcome = await service.deleteRules(SELECTED);
    expect(outcome.message).toBe(
      'Deleted 1 of 2 rules, then UFW said: ERROR: Could not delete rule 2',
    );
    expect(deleteCalls(state)).toEqual(['3', '2']);
  });
});

describe('addRule', () => {
  const input = {
    action: 'allow',
    port: '8080',
    protocol: 'tcp',
    source: '1.2.3.4',
    comment: '',
  };

  it('runs ufw-manager with an argv array', async () => {
    const {service, state} = createFakes({rules: RULES});
    const outcome = await service.addRule(input);
    expect(outcome).toEqual({
      type: 'success',
      message: 'Rule added',
      shouldRefresh: true,
    });
    expect(state.calls.at(-1)).toEqual([
      'ufw',
      'allow',
      'proto',
      'tcp',
      'from',
      '1.2.3.4',
      'to',
      'any',
      'port',
      '8080',
    ]);
  });

  it('refuses a deny on the SSH port and allows a limit', async () => {
    const {service, state} = createFakes({rules: RULES});
    const denied = await service.addRule({
      ...input,
      action: 'deny',
      port: '20:30',
    });
    expect(denied).toMatchObject({type: 'error', shouldRefresh: false});
    expect(state.calls).toHaveLength(0);
    const limited = await service.addRule({
      ...input,
      action: 'limit',
      port: '22',
    });
    expect(limited.type).toBe('success');
  });

  it('surfaces the ufw-manager error message', async () => {
    const {service} = createFakes({rules: RULES});
    const outcome = await service.addRule({...input, port: '9999'});
    expect(outcome).toEqual({
      type: 'error',
      message: 'ERROR: Bad port',
      shouldRefresh: false,
    });
  });
});

describe('getPage', () => {
  it('reports a missing ufw-manager', async () => {
    const {service} = createFakes({rules: RULES, containers: []});
    expect(await service.getPage()).toEqual({state: 'missing'});
  });

  it('reports an unreachable Docker', async () => {
    const service = createFirewallService({
      listContainers: async () => {
        throw new Error('connect ENOENT /var/run/docker.sock');
      },
    });
    expect(await service.getPage()).toEqual({
      state: 'docker-error',
      error: 'connect ENOENT /var/run/docker.sock',
    });
  });

  it('finds a container listed by image id', async () => {
    const {service} = createFakes({
      rules: RULES,
      containers: [{...CONTAINER, Image: 'sha256:abc'}],
    });
    expect((await service.getPage()).state).toBe('ready');
  });
});

describe('describeExecResult', () => {
  it('drops the command echo and falls back to the exit code', () => {
    expect(
      describeExecResult({exitCode: 2, stdout: '-> ufw route x\n', stderr: ''}),
    ).toEqual({isOk: false, message: 'ufw-manager exited with code 2.'});
  });
});
