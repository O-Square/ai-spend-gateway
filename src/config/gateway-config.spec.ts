import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  InvalidGatewayConfigError,
  parseGatewayConfig,
} from './gateway-config.js';

const hash = 'a'.repeat(64);

describe('parseGatewayConfig', () => {
  it('accepts the shipped demo config', () => {
    expect(() =>
      parseGatewayConfig(
        JSON.parse(readFileSync('config/gateway.json', 'utf8')),
      ),
    ).not.toThrow();
  });

  it('refuses a plain key where a hash belongs', () => {
    expect(() =>
      parseGatewayConfig({
        tenants: { acme: { apiKeySha256: ['sk-gw-plain'] } },
        models: {},
      }),
    ).toThrow(/apiKeySha256.0: must be a lowercase hex SHA-256/);
  });

  it('refuses unknown fields, so a typo is not silently ignored', () => {
    expect(() =>
      parseGatewayConfig({
        tenants: { acme: { apiKeySha256: [hash], budgte: 1 } },
        models: {},
      }),
    ).toThrow(InvalidGatewayConfigError);
  });

  it('refuses one key shared by two tenants', () => {
    expect(() =>
      parseGatewayConfig({
        tenants: { a: { apiKeySha256: [hash] }, b: { apiKeySha256: [hash] } },
        models: {},
      }),
    ).toThrow(/tenants.b: shares an API key with a/);
  });
});
