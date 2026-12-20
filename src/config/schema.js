import {omitBy} from 'es-toolkit';
import {z} from 'zod';

export const DEFAULT_UFW_MANAGER_IMAGE = 'ghcr.io/mahelbir/ufw-manager';
export const MIN_PASSWORD_LENGTH = 32;
export const MIN_PASSWORD_DISTINCT_CHARACTERS = 12;
const REQUIRED_CHARACTER_CLASSES = Object.freeze([/[a-z]/i, /\d/]);
const WEAK_PASSWORD_MESSAGE = `Must be empty to turn the login off, or a random password of at least ${MIN_PASSWORD_LENGTH} characters with letters and digits, using at least ${MIN_PASSWORD_DISTINCT_CHARACTERS} different characters. The value Coolify generates meets this.`;

export function isStrongPassword(password) {
  return (
    password.length >= MIN_PASSWORD_LENGTH &&
    REQUIRED_CHARACTER_CLASSES.every(pattern => pattern.test(password)) &&
    new Set(password).size >= MIN_PASSWORD_DISTINCT_CHARACTERS
  );
}

export function getEnvSchema() {
  return z.preprocess(
    env => omitBy(env, envValue => envValue === ''),
    z.object({
      NODE_ENV: z
        .enum(['development', 'test', 'production'])
        .default('development'),
      PORT: z.coerce
        .number('Must be set to a port number')
        .int()
        .min(1)
        .max(65535),
      LOG_LEVEL: z
        .string()
        .trim()
        .pipe(z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']))
        .default('info'),
      SERVICE_PASSWORD_COMPANION: z
        .string()
        .default('')
        .refine(
          value => value === '' || isStrongPassword(value),
          WEAK_PASSWORD_MESSAGE,
        ),
      UFW_MANAGER_IMAGE: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9._\-/:@]+$/, 'Must be an image name')
        .default(DEFAULT_UFW_MANAGER_IMAGE),
    }),
  );
}
