import {z} from 'zod';
import {listField} from '../../lib/settings-fields.js';
import {isMultiPortSpec, isPortListTooLong, parsePortSpec} from './ports.js';
import {isAddressOrCidr} from './ufw-status.js';

export const UFW_COMMAND = 'ufw';
export const RULE_ACTIONS = Object.freeze(['allow', 'deny', 'reject', 'limit']);
export const RULE_PROTOCOLS = Object.freeze(['tcp', 'udp', 'any']);
export const ADDRESS_LOOKUP_URL = 'https://icanhazip.com';
const MAX_COMMENT_LENGTH = 64;
const MAX_RULE_NUMBER = 100000;
const COMMENT_PATTERN = /^(?:[A-Za-z0-9][\w .,:;@()/+=-]*)?$/;
const PORT_HELP = 'Enter a port, a range like 5000:5010 or a list like 80,443.';

export const ruleInputSchema = z
  .object({
    action: z.enum(RULE_ACTIONS, {error: 'Pick an action.'}),
    port: z
      .string({error: PORT_HELP})
      .trim()
      .refine(value => parsePortSpec(value) !== null, {error: PORT_HELP})
      .refine(value => !isPortListTooLong(parsePortSpec(value) ?? []), {
        error: 'UFW takes at most 15 ports in one rule; a range counts as two.',
      }),
    protocol: z.enum(RULE_PROTOCOLS, {error: 'Pick a protocol.'}),
    source: z
      .string()
      .trim()
      .default('')
      .transform(value =>
        value === '' || /^any$/i.test(value) ? 'any' : value,
      )
      .refine(value => value === 'any' || isAddressOrCidr(value), {
        error: 'The source must be any, an IPv4 or IPv6 address, or a CIDR.',
      }),
    comment: z
      .string()
      .trim()
      .max(MAX_COMMENT_LENGTH, {
        error: `Keep the comment under ${MAX_COMMENT_LENGTH} characters.`,
      })
      .regex(COMMENT_PATTERN, {
        error:
          'The comment starts with a letter or digit and uses letters, digits, spaces and . , : ; @ ( ) / + = _ - only.',
      })
      .default(''),
  })
  .transform(input => ({...input, portRanges: parsePortSpec(input.port)}))
  .superRefine((input, context) => {
    if (input.protocol === 'any' && isMultiPortSpec(input.portRanges)) {
      context.addIssue({
        code: 'custom',
        path: ['protocol'],
        message: 'A port range or list needs TCP or UDP.',
      });
    }
  });

export const deleteInputSchema = z.object({
  number: z.coerce.number().int().min(1).max(MAX_RULE_NUMBER),
  signature: z.string().trim().min(1).max(1000),
});

const SELECTED_RULE_PATTERN = /^(\d+):([\s\S]+)$/;
const SELECT_RULES_MESSAGE = 'Select at least one rule.';

export function toSelectedRuleValue({number, signature}) {
  return `${number}:${signature}`;
}

const selectedRuleSchema = z
  .string()
  .regex(SELECTED_RULE_PATTERN, {error: SELECT_RULES_MESSAGE})
  .transform(value => {
    const [, number, signature] = SELECTED_RULE_PATTERN.exec(value);
    return {number, signature};
  })
  .pipe(deleteInputSchema);

export const bulkDeleteInputSchema = z.object({
  rules: listField(
    z
      .array(selectedRuleSchema)
      .min(1, {error: SELECT_RULES_MESSAGE})
      .max(MAX_RULE_NUMBER),
  ),
});

export function buildAddRuleArgv(input) {
  const {action, port, protocol, source, comment} =
    ruleInputSchema.parse(input);
  return [
    UFW_COMMAND,
    action,
    ...(protocol === 'any' ? [] : ['proto', protocol]),
    'from',
    source,
    'to',
    'any',
    'port',
    port,
    ...(comment === '' ? [] : ['comment', comment]),
  ];
}

export function buildDeleteRuleArgv(number) {
  const parsed = deleteInputSchema.shape.number.parse(number);
  return [UFW_COMMAND, '--force', 'delete', String(parsed)];
}

export const LIST_RULES_ARGV = Object.freeze([UFW_COMMAND, 'list']);
