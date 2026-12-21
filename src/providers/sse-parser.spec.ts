import { describe, expect, it } from 'vitest';
import { parseSse } from './sse-parser.js';
import { collect, sseResponse } from './testing.js';

describe('parseSse', () => {
  it('reassembles events split across network chunks', async () => {
    const res = sseResponse([
      'data: {"a"',
      ':1}\n',
      '\nevent: ping\ndata: x\n\n',
    ]);
    expect(await collect(parseSse(res.body!))).toEqual([
      { data: '{"a":1}' },
      { event: 'ping', data: 'x' },
    ]);
  });

  it('joins multi-line data, accepts CRLF and skips comments', async () => {
    const res = sseResponse([
      ': keep-alive\r\n\r\ndata: one\r\ndata: two\r\n\r\n',
    ]);
    expect(await collect(parseSse(res.body!))).toEqual([{ data: 'one\ntwo' }]);
  });

  it('yields a last event that lacks its blank line', async () => {
    expect(
      await collect(parseSse(sseResponse(['data: [DONE]']).body!)),
    ).toEqual([{ data: '[DONE]' }]);
  });
});
