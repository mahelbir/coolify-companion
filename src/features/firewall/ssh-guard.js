import {rangesCoverPort} from './ports.js';

const SSH_APP_PATTERN = /^(?:open)?ssh\b/i;
const SSH_PROTOCOLS = new Set(['any', 'tcp']);
const BLOCKING_ACTIONS = new Set(['deny', 'reject']);

export function isSshApp(app) {
  return typeof app === 'string' && SSH_APP_PATTERN.test(app.trim());
}

export function doPortsCoverSsh({portRanges, protocol}, sshPorts) {
  if (!SSH_PROTOCOLS.has(protocol ?? 'any')) {
    return false;
  }
  if (portRanges === null || portRanges === undefined) {
    return true;
  }
  return sshPorts.some(port => rangesCoverPort(portRanges, port));
}

export function isRuleLocked(rule, sshPorts) {
  const {destination} = rule;
  if (destination.app !== null) {
    return isSshApp(destination.app);
  }
  return doPortsCoverSsh(destination, sshPorts);
}

export function isBlockingSshRule({action, portRanges, protocol}, sshPorts) {
  return (
    BLOCKING_ACTIONS.has(action) &&
    doPortsCoverSsh({portRanges, protocol}, sshPorts)
  );
}
