/**
 * Reads a Server-Sent Events body into events. SSE is line-based: `data:`
 * lines (several make one multi-line payload), an optional `event:` name, and
 * a blank line ending each event. Network chunks don't line up with events,
 * so we keep the unfinished tail between reads.
 */
export interface SseEvent {
  event?: string;
  data: string;
}

export async function* parseSse(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder();
  let buffer = '';
  let event: string | undefined;
  let data: string[] = [];

  const flush = (): SseEvent | undefined => {
    if (data.length === 0) {
      event = undefined;
      return undefined;
    }
    const out: SseEvent = {
      data: data.join('\n'),
      ...(event ? { event } : {}),
    };
    event = undefined;
    data = [];
    return out;
  };

  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true });
    let newline: number;
    while ((newline = buffer.search(/\r\n|\r|\n/)) !== -1) {
      const line = buffer.slice(0, newline);
      const width = buffer.startsWith('\r\n', newline) ? 2 : 1;
      buffer = buffer.slice(newline + width);
      if (line === '') {
        const done = flush();
        if (done) yield done;
      } else if (line.startsWith(':')) {
        // A comment: keep-alive pings use these.
      } else {
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        const value =
          colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
        if (field === 'data') data.push(value);
        else if (field === 'event') event = value;
      }
    }
  }
  buffer += decoder.decode();
  if (buffer !== '' && buffer.startsWith('data:'))
    data.push(buffer.slice(5).replace(/^ /, ''));
  const last = flush();
  if (last) yield last;
}
