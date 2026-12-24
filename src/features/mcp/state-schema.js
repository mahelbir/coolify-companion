import {z} from 'zod';

const payloadSchema = z.record(z.string(), z.unknown());

const refreshTokenSchema = z.object({
  hash: z.string(),
  payload: payloadSchema,
  expiresAt: z.number(),
  consumedAt: z.number().nullable().default(null),
});

const connectionSchema = z.object({
  client: payloadSchema,
  redirectUri: z.string(),
  grant: payloadSchema,
  connectedAt: z.string(),
  usedAt: z.string(),
  refreshTokens: z.array(refreshTokenSchema).default([]),
});

export const mcpStateSchema = z
  .object({
    connections: z.record(z.string(), connectionSchema).prefault({}),
  })
  .prefault({});
