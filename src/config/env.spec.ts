import { describe, expect, it } from 'vitest';
import { pgliteDataDir } from '../db/database.module.js';
import { InvalidEnvError, parseEnv } from './env.js';

const base = {
  DATABASE_URL: 'postgres://gateway:secret@localhost:5432/gateway',
};

describe('parseEnv', () => {
  it('fills in defaults', () => {
    expect(parseEnv(base)).toMatchObject({
      PORT: 3000,
      GATEWAY_CONFIG: 'config/gateway.json',
      PRICES_FILE: 'config/prices.json',
      PROVIDER_TIMEOUT_MS: 60_000,
    });
  });

  it('requires a database', () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL: is required/);
  });

  it('accepts pglite URLs for local trials', () => {
    expect(parseEnv({ DATABASE_URL: 'pglite://memory' }).DATABASE_URL).toBe(
      'pglite://memory',
    );
    expect(() => parseEnv({ DATABASE_URL: 'mysql://x' })).toThrow(
      InvalidEnvError,
    );
  });

  it('treats empty optional values as unset, as Docker Compose passes them', () => {
    const env = parseEnv({
      ...base,
      ALERT_WEBHOOK_URL: '',
      OPENAI_API_KEY: '',
      AZURE_OPENAI_BASE_URL: '',
    });
    expect(env.ALERT_WEBHOOK_URL).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.AZURE_OPENAI_BASE_URL).toBeUndefined();
  });

  it('never echoes a value in its error, so a crash log leaks no secret', () => {
    try {
      parseEnv({ DATABASE_URL: 'postgres-but-wrong://user:hunter2@db' });
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).toContain('DATABASE_URL');
      expect((error as Error).message).not.toContain('hunter2');
    }
  });
});

describe('pgliteDataDir', () => {
  it('reads memory, a folder, or nothing for a postgres URL', () => {
    expect(pgliteDataDir('pglite://memory')).toBeUndefined();
    expect(pgliteDataDir('pglite://')).toBeUndefined();
    expect(pgliteDataDir('pglite://./.data')).toBe('./.data');
    expect(pgliteDataDir('postgres://x')).toBeNull();
  });
});
