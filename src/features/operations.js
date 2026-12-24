import {backupsOperations} from './backups/operations.js';
import {firewallOperations} from './firewall/operations.js';
import {mcpOperations} from './mcp/operations.js';
import {settingsOperations} from './settings/operations.js';
import {updatesOperations} from './updates/operations.js';

export const operations = Object.freeze(
  [
    updatesOperations,
    backupsOperations,
    firewallOperations,
    settingsOperations,
    mcpOperations,
  ].flatMap(pageOperations => Object.values(pageOperations)),
);
