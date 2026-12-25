import {z} from 'zod';

const MAX_ADDRESS_LENGTH = 2048;
const ADDRESS_HELP =
  'Enter the address you open this panel at, such as https://panel.example.com.';
const ADDRESS_SCHEME_HELP =
  'The address has to start with https://. Only localhost works with http://.';
const HOSTNAME_PATTERN = /^(?:[\w.-]+|\[[\da-f:.]+\])$/;
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

function isWebAddress(address) {
  const {protocol, hostname, username, password} = URL.parse(address) ?? {};
  return (
    /^https?:$/.test(protocol) &&
    HOSTNAME_PATTERN.test(hostname) &&
    username === '' &&
    password === ''
  );
}

export function isLoopbackAddress(address) {
  return LOOPBACK_HOSTNAMES.has(new URL(address).hostname);
}

function isSafeAddress(address) {
  return address.startsWith('https:') || isLoopbackAddress(address);
}

export const addressField = z
  .string({error: ADDRESS_HELP})
  .trim()
  .max(MAX_ADDRESS_LENGTH, {error: ADDRESS_HELP})
  .refine(isWebAddress, {error: ADDRESS_HELP, abort: true})
  .refine(isSafeAddress, {error: ADDRESS_SCHEME_HELP})
  .transform(address => new URL(address).origin);

export const mcpSettingsSchema = z
  .object({
    isEnabled: z.boolean().default(false),
    address: z.string().default(''),
    isCoolifyIncluded: z.boolean().default(false),
  })
  .prefault({});
