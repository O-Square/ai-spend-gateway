import { once } from 'node:events';
import type { Response } from 'express';

/**
 * Writes Server-Sent Events the way OpenAI streams chat completions:
 * one `data: <json>` event per chunk and `data: [DONE]` at the end.
 */
export class SseWriter {
  private opened = false;

  constructor(private readonly res: Response) {}

  get isOpen(): boolean {
    return this.opened;
  }

  /** Sends the status and headers. After this the status can't change. */
  open(headers: Record<string, string> = {}): void {
    if (this.opened) return;
    this.res.status(200);
    this.res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    this.res.setHeader('Cache-Control', 'no-cache, no-transform');
    this.res.setHeader('Connection', 'keep-alive');
    // nginx and some load balancers buffer responses unless told not to,
    // which turns a stream back into one late blob.
    this.res.setHeader('X-Accel-Buffering', 'no');
    for (const [name, value] of Object.entries(headers))
      this.res.setHeader(name, value);
    this.res.flushHeaders();
    this.opened = true;
  }

  /**
   * Writes one event. When the client reads slower than the provider writes,
   * `write` returns false; waiting for 'drain' keeps the gateway from
   * buffering a whole answer in memory per slow client (backpressure).
   */
  async send(data: unknown): Promise<void> {
    this.open();
    if (this.res.writableEnded || this.res.destroyed) return;
    const ok = this.res.write(`data: ${JSON.stringify(data)}\n\n`);
    if (!ok && !this.res.destroyed) {
      await Promise.race([once(this.res, 'drain'), once(this.res, 'close')]);
    }
  }

  /** Ends a complete stream. */
  done(): void {
    if (this.res.writableEnded || this.res.destroyed) return;
    this.open();
    this.res.end('data: [DONE]\n\n');
  }

  /**
   * Ends a stream that broke halfway. There is no status code left to set,
   * so the error goes in-band as a last event, and there is no [DONE]:
   * clients can tell the answer is incomplete.
   */
  fail(error: { message: string; type: string; code?: string | null }): void {
    if (this.res.writableEnded || this.res.destroyed) return;
    this.open();
    this.res.end(
      `data: ${JSON.stringify({ error: { ...error, param: null } })}\n\n`,
    );
  }
}
