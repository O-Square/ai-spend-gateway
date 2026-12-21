import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  ACME_KEY,
  startTestApp,
  SUPPORT_TAGS,
  type TestApp,
} from './support/app.js';

let t: TestApp;
let url: string;
beforeAll(async () => {
  t = await startTestApp();
  await t.app.listen(0);
  url = `http://127.0.0.1:${(t.app.getHttpServer().address() as AddressInfo).port}`;
});
afterAll(() => t.close());

// A client that gives up must not leave the provider generating (and
// billing) an answer nobody will read.
it('cancels the provider call when the client hangs up', async () => {
  t.fake.enqueue({ kind: 'hang' });
  const client = new AbortController();
  const pending = fetch(`${url}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ACME_KEY}`,
      'Content-Type': 'application/json',
      ...SUPPORT_TAGS,
    },
    body: JSON.stringify({
      model: 'fake-large',
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    }),
    signal: client.signal,
  }).catch(() => undefined);

  await expect.poll(() => t.fake.received.length).toBe(1);
  client.abort();
  await pending;
  await expect.poll(() => t.fake.aborted).toBe(1);
  // ...and the ledger says the client left, not that the provider failed.
  await expect
    .poll(async () => (await t.ledger()).at(-1)?.status)
    .toBe('client_closed');
});
