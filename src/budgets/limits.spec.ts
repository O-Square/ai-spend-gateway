import { describe, expect, it } from 'vitest';
import type { ChatRequest } from '../openai/chat-schema.js';
import { applyLimits } from './limits.js';

const limits = { maxOutputTokens: 1_000, maxInputTokens: 50 };
const req = (extra: Partial<ChatRequest> = {}): ChatRequest => ({
  model: 'm',
  messages: [{ role: 'user', content: 'hello' }],
  ...extra,
});

describe('applyLimits', () => {
  it('gives a request without a limit the tenant limit', () => {
    const { request, maxOutputTokens } = applyLimits(req(), limits);
    expect(request.max_completion_tokens).toBe(1_000);
    expect(maxOutputTokens).toBe(1_000);
  });

  it('clamps a request that asks for more', () => {
    expect(
      applyLimits(req({ max_completion_tokens: 50_000 }), limits).request
        .max_completion_tokens,
    ).toBe(1_000);
  });

  it('keeps a lower limit the app set', () => {
    expect(applyLimits(req({ max_tokens: 200 }), limits).request).toMatchObject(
      { max_tokens: 200 },
    );
  });

  it('keeps the legacy max_tokens field when that is what the app used', () => {
    const { request } = applyLimits(req({ max_tokens: 5_000 }), limits);
    expect(request.max_tokens).toBe(1_000);
    expect(request.max_completion_tokens).toBeUndefined();
  });

  it('refuses a request whose input is over the limit', () => {
    expect(() =>
      applyLimits(
        req({ messages: [{ role: 'user', content: 'x'.repeat(400) }] }),
        limits,
      ),
    ).toThrow(/Request too large/);
  });
});
