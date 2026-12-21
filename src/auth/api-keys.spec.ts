import { describe, expect, it } from 'vitest';
import { bearerKey, hashApiKey, KEY_PREFIX, newApiKey } from './api-keys.js';

describe('api keys', () => {
  it('makes unique, prefixed keys', () => {
    const a = newApiKey();
    expect(a.startsWith(KEY_PREFIX)).toBe(true);
    expect(a).not.toBe(newApiKey());
  });

  it('hashes to lowercase hex SHA-256', () => {
    expect(hashApiKey('sk-gw-demo-acme')).toBe(
      '3a63c8009d4dc1d1164dcbfce90c219faf13b98601e6475972e4ddb4291e6b7f',
    );
  });

  it.each([
    ['Bearer sk-gw-abc', 'sk-gw-abc'],
    ['bearer   sk-gw-abc  ', 'sk-gw-abc'],
    ['Basic abc', undefined],
    ['Bearer', undefined],
    [undefined, undefined],
  ])('reads %j as %j', (header, key) => {
    expect(bearerKey(header)).toBe(key);
  });
});
