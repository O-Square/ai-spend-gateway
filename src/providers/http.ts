import { ProviderError } from './provider.js';

export type FetchFn = typeof fetch;

/**
 * POSTs JSON to a provider and turns every way that can fail into a
 * ProviderError the gateway can reason about: an HTTP status, a timeout, a
 * network error, or our own abort because the client left.
 */
export async function postJson(
  provider: string,
  fetchFn: FetchFn,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    throw fromFetchError(provider, error, signal);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ProviderError(
      provider,
      'http',
      `${provider} answered ${res.status}: ${errorMessage(text)}`,
      res.status,
      retryAfterMs(res.headers.get('retry-after')),
    );
  }
  return res;
}

export function fromFetchError(
  provider: string,
  error: unknown,
  signal: AbortSignal,
): ProviderError {
  if (error instanceof ProviderError) return error;
  if (signal.aborted) {
    const reason: unknown = signal.reason;
    const timedOut =
      reason instanceof DOMException && reason.name === 'TimeoutError';
    return new ProviderError(
      provider,
      timedOut ? 'timeout' : 'aborted',
      timedOut ? 'timed out' : 'aborted',
    );
  }
  return new ProviderError(
    provider,
    'network',
    (error as Error).message ?? 'network error',
  );
}

/** Retry-After is either seconds or an HTTP date. */
export function retryAfterMs(
  header: string | null,
  now = Date.now(),
): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/** The provider's own message, short, without echoing whole request bodies. */
function errorMessage(text: string): string {
  try {
    const parsed = JSON.parse(text) as {
      error?: { message?: string } | string;
      message?: string;
    };
    const message =
      typeof parsed.error === 'string'
        ? parsed.error
        : (parsed.error?.message ?? parsed.message);
    if (message) return message.slice(0, 300);
  } catch {
    // not JSON
  }
  return text.slice(0, 300) || 'no details';
}
