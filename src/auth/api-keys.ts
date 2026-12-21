import { createHash, randomBytes } from 'node:crypto';

/** Every gateway key starts with this, so secret scanners can spot one. */
export const KEY_PREFIX = 'sk-gw-';

export function newApiKey(): string {
  return KEY_PREFIX + randomBytes(24).toString('base64url');
}

export function hashApiKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

/**
 * Pulls the key from `Authorization: Bearer <key>`, the header every OpenAI
 * client already sends. Apps keep their SDK and change only the base URL and
 * the key.
 */
export function bearerKey(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1];
}
