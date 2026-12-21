import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import type { GatewayConfig } from '../src/config/gateway-config.js';
import { callContents } from '../src/db/schema.js';
import { ContentLogService } from '../src/ledger/content-log.service.js';
import {
  ACME_KEY,
  baseConfig,
  sseEvents,
  streamedText,
  SUPPORT_TAGS,
  startTestApp,
  type TestApp,
} from './support/app.js';

const MESSAGE =
  'Hi, my name is Lea Martin. Refund to DE89 3704 0044 0532 0130 00 and confirm at lea.martin@example.com or +49 30 1234567.';

function configWith(tenant: Partial<GatewayConfig['tenants'][string]>) {
  const config = baseConfig();
  Object.assign(config.tenants['acme']!, tenant);
  return config;
}

describe('masking personal data', () => {
  let t: TestApp;
  afterEach(() => t.close());

  const chat = (body: object = {}) =>
    t.http
      .post('/v1/chat/completions')
      .set('Authorization', `Bearer ${ACME_KEY}`)
      .set(SUPPORT_TAGS)
      .send({
        model: 'fake-large',
        messages: [
          { role: 'system', content: 'You help support agents.' },
          { role: 'user', content: MESSAGE },
        ],
        ...body,
      });

  it('sends placeholders to the provider and the real values back to the app', async () => {
    t = await startTestApp({
      config: configWith({ masking: ['email', 'phone', 'iban', 'person'] }),
    });
    const res = await chat().expect(200);

    const sent = JSON.stringify(t.fake.received[0]?.request.messages);
    expect(sent).not.toContain('lea.martin@example.com');
    expect(sent).not.toContain('Lea Martin');
    expect(sent).not.toContain('DE89');
    expect(sent).not.toContain('1234567');
    expect(sent).toContain('[EMAIL_1]');
    expect(sent).toContain('[IBAN_1]');

    // The fake echoes what it received; the app gets its own data back.
    expect(res.body.choices[0].message.content).toBe(`Echo: ${MESSAGE}`);
    expect((await t.ledger()).at(-1)?.maskedEntities).toBe(4);
  });

  it('restores placeholders in a streamed answer', async () => {
    t = await startTestApp({
      config: configWith({ masking: ['email', 'person'] }),
    });
    const res = await chat({ stream: true }).expect(200);
    const events = sseEvents(res.text);
    expect(streamedText(events)).toBe(`Echo: ${MESSAGE}`);
    expect(events.at(-1)).toBe('[DONE]');
  });

  it('masks nothing for tenants that did not turn it on', async () => {
    t = await startTestApp();
    await chat().expect(200);
    expect(JSON.stringify(t.fake.received[0]?.request.messages)).toContain(
      'lea.martin@example.com',
    );
    expect((await t.ledger()).at(-1)?.maskedEntities).toBe(0);
  });
});

describe('content logging', () => {
  let t: TestApp;
  afterEach(() => t.close());

  const chat = () =>
    t.http
      .post('/v1/chat/completions')
      .set('Authorization', `Bearer ${ACME_KEY}`)
      .set(SUPPORT_TAGS)
      .send({
        model: 'fake-large',
        messages: [{ role: 'user', content: MESSAGE }],
      });

  it('stores no prompt or answer text by default', async () => {
    t = await startTestApp();
    await chat().expect(200);
    expect(await t.db.select().from(callContents)).toEqual([]);
  });

  it('stores only the masked text for tenants that opted in', async () => {
    t = await startTestApp({
      config: configWith({
        masking: ['email', 'phone', 'iban', 'person'],
        contentLogging: { enabled: true, retentionDays: 7 },
      }),
    });
    const res = await chat().expect(200);
    const [row] = await t.db.select().from(callContents);
    expect(row?.requestId).toBe(res.headers['x-gateway-request-id']);
    expect(row?.answer).toContain('[EMAIL_1]');
    expect(JSON.stringify(row)).not.toContain('lea.martin@example.com');
  });

  it('deletes content past the retention period, and of unknown tenants', async () => {
    t = await startTestApp({
      config: configWith({
        contentLogging: { enabled: true, retentionDays: 7 },
      }),
    });
    await chat().expect(200);
    await t.db.execute(
      sql`insert into call_contents (request_id, tenant_id, messages, created_at)
          values ('old', 'acme', '[]', now() - interval '8 days'),
                 ('gone-tenant', 'initech', '[]', now())`,
    );
    const deleted = await t.app.get(ContentLogService).purge();
    expect(deleted).toBe(2);
    const left = await t.db
      .select({ id: callContents.requestId })
      .from(callContents);
    expect(left).toHaveLength(1);
    expect(left[0]?.id).not.toBe('old');
  });
});
