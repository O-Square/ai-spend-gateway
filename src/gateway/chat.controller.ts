import { randomUUID } from 'node:crypto';
import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { InjectGatewayConfig } from '../config/config.module.js';
import type { GatewayConfig } from '../config/gateway-config.js';
import { type ChatRequest, chatRequestSchema } from '../openai/chat-schema.js';
import { formatUsd } from '../pricing/cost.js';
import { parseTags } from '../tags/tags.js';
import { GatewayService } from './gateway.service.js';
import { SseWriter } from './sse-writer.js';

/**
 * The one endpoint apps talk to. Same path, same body, same answers as
 * OpenAI's, so an app switches by changing its base URL and key, and adds
 * its tags as headers.
 */
@Controller('v1')
export class ChatController {
  constructor(
    private readonly gateway: GatewayService,
    @InjectGatewayConfig() private readonly config: GatewayConfig,
  ) {}

  @Post('chat/completions')
  @HttpCode(200)
  async create(
    @Body(new ZodValidationPipe(chatRequestSchema)) body: ChatRequest,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const tenantId = req.tenantId!;
    const tenant = this.config.tenants[tenantId]!;
    const tags = parseTags(req.headers, {
      required: tenant.requiredTags,
      teams: tenant.teams,
    });
    const requestId = requestIdFrom(req.headers['x-request-id']);
    res.setHeader('x-gateway-request-id', requestId);

    // Listen on the response, not the request: the request's 'close' fires
    // as soon as its body has been read, long before the client leaves.
    const hangUp = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) hangUp.abort(new Error('client disconnected'));
    });
    const task = req.headers['x-gateway-task'];
    const ctx = {
      requestId,
      tenantId,
      tags,
      taskHeader: Array.isArray(task) ? task[0] : task,
      signal: hangUp.signal,
    };

    if (body.stream) {
      await this.gateway.stream(ctx, body, new SseWriter(res));
      return;
    }
    const { completion, costNanos, headers } = await this.gateway.complete(
      ctx,
      body,
    );
    for (const [name, value] of Object.entries(headers))
      res.setHeader(name, value);
    // What this call cost, for apps that want to show or log it. Streams
    // can't carry it: their headers leave before the tokens are counted.
    if (costNanos !== null)
      res.setHeader('x-gateway-cost-usd', formatUsd(costNanos, 9));
    res.json(completion);
  }
}

/** Keeps the caller's request id when it is a sane one, so logs line up. */
function requestIdFrom(header: string | string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  return value && /^[A-Za-z0-9._:-]{1,100}$/.test(value) ? value : randomUUID();
}
