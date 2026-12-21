import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { type ChatRequest, chatRequestSchema } from '../openai/chat-schema.js';
import { GatewayService } from './gateway.service.js';
import { SseWriter } from './sse-writer.js';

/**
 * The one endpoint apps talk to. Same path, same body, same answers as
 * OpenAI's, so an app switches by changing its base URL and key.
 */
@Controller('v1')
export class ChatController {
  constructor(private readonly gateway: GatewayService) {}

  @Post('chat/completions')
  @HttpCode(200)
  async create(
    @Body(new ZodValidationPipe(chatRequestSchema)) body: ChatRequest,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    // When the client hangs up, stop the provider call too: a long answer
    // nobody reads is still billed.
    const hangUp = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) hangUp.abort(new Error('client disconnected'));
    });
    const ctx = { tenantId: req.tenantId!, signal: hangUp.signal };

    if (body.stream) {
      await this.gateway.stream(ctx, body, new SseWriter(res));
      return;
    }
    const completion = await this.gateway.complete(ctx, body);
    res.json(completion);
  }
}
