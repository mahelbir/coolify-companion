import {glob, readFile} from 'node:fs/promises';
import {Mutex, uniq} from 'es-toolkit';
import {config} from '../../config/index.js';
import {DEFAULT_UFW_MANAGER_IMAGE} from '../../config/schema.js';
import {docker, execInContainer, inspectContainer} from '../../lib/docker.js';
import {fromHostPath, toHostPath} from '../../lib/host-fs.js';
import {findUfwManagerContainer} from './detection.js';
import {
  buildAddRuleArgv,
  buildDeleteRuleArgv,
  LIST_RULES_ARGV,
  ruleInputSchema,
  toSelectedRuleValue,
} from './rule-input.js';
import {sortRulesByPort} from './rule-order.js';
import {isBlockingSshRule, isRuleLocked} from './ssh-guard.js';
import {detectSshPorts} from './ssh-ports.js';
import {loadTemplates} from './templates.js';
import {parseUfwStatus} from './ufw-status.js';

export const BlockState = Object.freeze({
  READY: 'ready',
  MISSING: 'missing',
  DOCKER_ERROR: 'docker-error',
});

const ECHO_LINE_PATTERN = /^-> ufw\b/;
const IMAGE_ID_PREFIX = 'sha256:';
const STALE_RULE_MESSAGE =
  'The rule list changed since it was shown. Check the refreshed list and try again.';

function toOutputLines(text) {
  return (text ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '' && !ECHO_LINE_PATTERN.test(line));
}

export function describeExecResult({exitCode, stdout, stderr}) {
  const errorLines = toOutputLines(stderr);
  const outputLines = toOutputLines(stdout);
  if (exitCode === 0) {
    return {isOk: true, message: outputLines.join(' ') || 'Done.'};
  }
  const lines = errorLines.length > 0 ? errorLines : outputLines;
  return {
    isOk: false,
    message: lines.join(' ') || `ufw-manager exited with code ${exitCode}.`,
  };
}

function success(message) {
  return {type: 'success', message, shouldRefresh: true};
}

function failure(message, shouldRefresh = true) {
  return {type: 'error', message, shouldRefresh};
}

function formatPorts(ports) {
  return ports.join(', ');
}

function describeLockedRules(numbers, sshPorts) {
  const ports = formatPorts(sshPorts);
  return numbers.length === 1
    ? `Rule ${numbers[0]} covers SSH (${ports}) and is locked.`
    : `Rules ${numbers.join(', ')} cover SSH (${ports}) and are locked.`;
}

export function createFirewallService({
  listContainers,
  inspectContainer: inspect,
  exec,
  readHostFile,
  expandHostGlob,
  imageName = DEFAULT_UFW_MANAGER_IMAGE,
}) {
  const mutex = new Mutex();

  async function resolveImageReference(container) {
    if (!container.Image?.startsWith(IMAGE_ID_PREFIX)) {
      return container;
    }
    const details = await inspect(container.Id);
    return {...container, Image: details?.Config?.Image ?? container.Image};
  }

  async function locate() {
    const containers = await listContainers();
    const resolved = await Promise.all(containers.map(resolveImageReference));
    return findUfwManagerContainer(resolved, imageName);
  }

  async function readFirewall(containerId) {
    try {
      const result = await exec(containerId, [...LIST_RULES_ARGV]);
      const outcome = describeExecResult(result);
      if (!outcome.isOk) {
        return {firewall: null, listError: outcome.message};
      }
      return {firewall: parseUfwStatus(result.stdout), listError: null};
    } catch (error) {
      return {firewall: null, listError: error.message};
    }
  }

  function readSshPorts() {
    return detectSshPorts({readFile: readHostFile, expandGlob: expandHostGlob});
  }

  async function withContainer(work) {
    let container;
    try {
      container = await locate();
    } catch (error) {
      return {state: BlockState.DOCKER_ERROR, error: error.message};
    }
    if (!container) {
      return {state: BlockState.MISSING};
    }
    return {state: BlockState.READY, container, ...(await work(container))};
  }

  async function readRulesBlock(container) {
    const [{firewall, listError}, ssh] = await Promise.all([
      readFirewall(container.id),
      readSshPorts(),
    ]);
    const rules = (firewall?.rules ?? []).map(rule => ({
      ...rule,
      isLocked: isRuleLocked(rule, ssh.ports),
      selectValue: toSelectedRuleValue(rule),
    }));
    return {
      firewall: firewall && {...firewall, rules: sortRulesByPort(rules)},
      listError,
      sshPorts: ssh.ports,
      sshErrors: ssh.errors,
    };
  }

  async function readTemplates(container) {
    try {
      const details = await inspect(container.id);
      const loaded = await loadTemplates({
        exec,
        containerId: container.id,
        env: details?.Config?.Env,
        labels: details?.Config?.Labels,
      });
      return {...loaded, templatesError: null};
    } catch (error) {
      return {
        templates: [],
        refusedTemplates: [],
        templatesError: error.message,
      };
    }
  }

  function getRulesBlock() {
    return withContainer(readRulesBlock);
  }

  function getPage() {
    return withContainer(async container => {
      const [block, templates] = await Promise.all([
        readRulesBlock(container),
        readTemplates(container),
      ]);
      return {...block, ...templates};
    });
  }

  async function runExclusive(work) {
    await mutex.acquire();
    try {
      return await work();
    } catch (error) {
      return failure(error.message);
    } finally {
      mutex.release();
    }
  }

  function addRule(input) {
    return runExclusive(async () => {
      const rule = ruleInputSchema.parse(input);
      const argv = buildAddRuleArgv(rule);
      const sshPorts = (await readSshPorts()).ports;
      if (isBlockingSshRule(rule, sshPorts)) {
        return failure(
          `Refused: this ${rule.action} rule covers the SSH port (${formatPorts(sshPorts)}) and could lock you out. Use limit instead.`,
          false,
        );
      }
      const container = await locate();
      if (!container) {
        return failure('ufw-manager is not running.', false);
      }
      const outcome = describeExecResult(await exec(container.id, argv));
      return outcome.isOk
        ? success(outcome.message)
        : failure(outcome.message, false);
    });
  }

  function deleteRules(selected) {
    return runExclusive(async () => {
      const container = await locate();
      if (!container) {
        return failure('ufw-manager is not running.');
      }
      const [{firewall, listError}, ssh] = await Promise.all([
        readFirewall(container.id),
        readSshPorts(),
      ]);
      if (listError !== null) {
        return failure(listError);
      }
      const rulesByNumber = new Map(
        firewall.rules.map(rule => [rule.number, rule]),
      );
      const isStale = selected.some(
        ({number, signature}) =>
          rulesByNumber.get(number)?.signature !== signature,
      );
      if (isStale) {
        return failure(STALE_RULE_MESSAGE);
      }
      const numbers = uniq(selected.map(({number}) => number)).sort(
        (left, right) => right - left,
      );
      const locked = numbers.filter(number =>
        isRuleLocked(rulesByNumber.get(number), ssh.ports),
      );
      if (locked.length > 0) {
        return failure(describeLockedRules(locked.toReversed(), ssh.ports));
      }
      for (const [index, number] of numbers.entries()) {
        const outcome = describeExecResult(
          await exec(container.id, buildDeleteRuleArgv(number)),
        );
        if (!outcome.isOk) {
          return failure(
            index === 0
              ? outcome.message
              : `Deleted ${index} of ${numbers.length} rules, then UFW said: ${outcome.message}`,
          );
        }
      }
      return success(
        numbers.length === 1
          ? `Rule ${numbers[0]} deleted.`
          : `${numbers.length} rules deleted.`,
      );
    });
  }

  function deleteRule(rule) {
    return deleteRules([rule]);
  }

  return {getRulesBlock, getPage, addRule, deleteRule, deleteRules};
}

export const firewallService = createFirewallService({
  listContainers: () => docker.listContainers(),
  inspectContainer,
  exec: execInContainer,
  readHostFile: hostPath => readFile(toHostPath(hostPath), 'utf8'),
  expandHostGlob: pattern =>
    Array.fromAsync(glob(toHostPath(pattern)), fromHostPath),
  imageName: config.ufwManagerImage,
});
