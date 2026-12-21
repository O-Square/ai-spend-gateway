import { describe, expect, it } from 'vitest';
import { retryAfterMs } from './http.js';

describe('retryAfterMs', () => {
  it('reads seconds', () => expect(retryAfterMs('2')).toBe(2000));
  it('reads an HTTP date', () => {
    const now = Date.parse('2026-12-21T10:00:00Z');
    expect(retryAfterMs('Mon, 21 Dec 2026 10:00:05 GMT', now)).toBe(5000);
  });
  it('ignores garbage', () => expect(retryAfterMs('soon')).toBeUndefined());
  it('ignores a missing header', () =>
    expect(retryAfterMs(null)).toBeUndefined());
});
