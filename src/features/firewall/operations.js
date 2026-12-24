import {z} from 'zod';
import {config} from '../../config/index.js';
import {defineOperation, refuse, succeed} from '../../lib/operations.js';
import {UFW_MANAGER_URL} from './detection.js';
import {ruleInputSchema, rulesDeleteInputSchema} from './rule-input.js';
import {firewallService} from './service.js';

function toOutcome({type, message, shouldRefresh}) {
  const describeOutcome = type === 'success' ? succeed : refuse;
  return describeOutcome(message, {shouldRefresh});
}

export function createFirewallOperations(service) {
  return Object.freeze({
    get: defineOperation({
      name: 'firewall_get',
      description:
        'Read the firewall: UFW rules with their number and signature, SSH ports, rule templates and whether ufw-manager runs.',
      input: z.strictObject({}),
      isReadOnly: true,
      run: async () =>
        succeed('', {
          ufwManagerUrl: UFW_MANAGER_URL,
          ufwManagerImage: config.ufwManagerImage,
          ...(await service.getPage()),
        }),
    }),

    rulesList: defineOperation({
      name: 'firewall_rules_list',
      description:
        'List the UFW rules with their number and signature, and the SSH ports. A locked rule covers SSH and cannot be deleted.',
      input: z.strictObject({}),
      isReadOnly: true,
      run: async () => succeed('', await service.getRulesBlock()),
    }),

    ruleAdd: defineOperation({
      name: 'firewall_rule_add',
      description:
        'Add a UFW rule. Without a source the rule applies to every address. A deny or reject rule that covers the SSH port is refused.',
      input: ruleInputSchema,
      run: async rule => toOutcome(await service.addRule(rule)),
    }),

    rulesDelete: defineOperation({
      name: 'firewall_rules_delete',
      description:
        'Delete UFW rules by the number and signature the rule list shows. Nothing is deleted when a rule moved since or covers SSH.',
      input: rulesDeleteInputSchema,
      run: async ({rules}) => toOutcome(await service.deleteRules(rules)),
    }),
  });
}

export const firewallOperations = createFirewallOperations(firewallService);
