import { Inject, Injectable } from '@nestjs/common';
import { InjectEnv, InjectGatewayConfig } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import type { GatewayConfig } from '../config/gateway-config.js';
import type { ChatCompletion, ChatRequest } from '../openai/chat-schema.js';
import { GatewayError } from '../openai/errors.js';
import { type ChatProvider, ProviderError } from '../providers/provider.js';
import { ProviderRegistry } from '../providers/provider-registry.js';
import type { SseWriter } from './sse-writer.js';

export interface CallContext {
  tenantId: string;
  /** Aborts when the client disconnects. */
  signal: AbortSignal;
}

/**
 * One chat request, from the app's call to the provider's answer.
 */
@Injectable()
export class GatewayService {
  constructor(
    @InjectEnv() private readonly env: Env,
    @InjectGatewayConfig() private readonly config: GatewayConfig,
    @Inject(ProviderRegistry) private readonly providers: ProviderRegistry,
  ) {}

  async complete(
    ctx: CallContext,
    request: ChatRequest,
  ): Promise<ChatCompletion> {
    const { provider, upstreamModel } = this.resolve(request.model);
    const signal = AbortSignal.any([
      ctx.signal,
      AbortSignal.timeout(this.env.PROVIDER_TIMEOUT_MS),
    ]);
    try {
      const { completion } = await provider.complete({
        upstreamModel,
        request,
        signal,
      });
      return { ...completion, model: request.model };
    } catch (error) {
      throw toClientError(error);
    }
  }

  async stream(
    ctx: CallContext,
    request: ChatRequest,
    out: SseWriter,
  ): Promise<void> {
    const { provider, upstreamModel } = this.resolve(request.model);
    const includeUsage = request.stream_options?.include_usage === true;
    const signal = AbortSignal.any([
      ctx.signal,
      AbortSignal.timeout(this.env.PROVIDER_TIMEOUT_MS),
    ]);

    // Until the provider answers, an error is still a normal HTTP error.
    let parts;
    try {
      parts = await provider.stream({ upstreamModel, request, signal });
    } catch (error) {
      throw toClientError(error);
    }

    out.open();
    try {
      for await (const part of parts) {
        if (part.kind === 'chunk') {
          await out.send({ ...part.chunk, model: request.model });
        } else if (includeUsage) {
          // OpenAI's format: a last chunk with no choices and the usage.
          await out.send({
            id: 'usage',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: request.model,
            choices: [],
            usage: {
              prompt_tokens:
                part.usage.inputTokens +
                part.usage.cachedInputTokens +
                part.usage.cacheWriteTokens,
              completion_tokens: part.usage.outputTokens,
              total_tokens:
                part.usage.inputTokens +
                part.usage.cachedInputTokens +
                part.usage.cacheWriteTokens +
                part.usage.outputTokens,
              prompt_tokens_details: {
                cached_tokens: part.usage.cachedInputTokens,
              },
            },
          });
        }
      }
      out.done();
    } catch {
      if (ctx.signal.aborted) return; // the client left: nobody to tell
      out.fail({
        message: 'The provider stream ended early',
        type: 'upstream_error',
        code: 'stream_interrupted',
      });
    }
  }

  private resolve(model: string): {
    provider: ChatProvider;
    upstreamModel: string;
  } {
    const entry = this.config.models[model];
    if (!entry) {
      throw new GatewayError(
        404,
        'not_found_error',
        `Model '${model}' is not available on this gateway`,
        'model_not_found',
      );
    }
    const provider = this.providers.get(entry.provider);
    if (!provider) {
      throw new GatewayError(
        503,
        'api_error',
        `Provider '${entry.provider}' is not configured`,
        'provider_unavailable',
      );
    }
    return { provider, upstreamModel: entry.upstreamModel ?? model };
  }
}

/** What the client sees when a provider call fails before any answer. */
function toClientError(error: unknown): GatewayError {
  if (error instanceof GatewayError) return error;
  if (error instanceof ProviderError) {
    if (
      error.kind === 'http' &&
      error.status !== undefined &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 429
    ) {
      // The request itself was bad (say, too long for the model): pass it on.
      return new GatewayError(
        error.status,
        'invalid_request_error',
        error.message,
        'upstream_rejected',
      );
    }
    if (error.kind === 'timeout' || error.kind === 'aborted') {
      return new GatewayError(
        504,
        'upstream_error',
        `Provider '${error.provider}' timed out`,
        'upstream_timeout',
      );
    }
    return new GatewayError(
      502,
      'upstream_error',
      `Provider '${error.provider}' failed`,
      'upstream_error',
    );
  }
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return new GatewayError(
      504,
      'upstream_error',
      'Provider timed out',
      'upstream_timeout',
    );
  }
  throw error;
}
