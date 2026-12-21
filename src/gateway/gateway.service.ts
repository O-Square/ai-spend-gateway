import { Inject, Injectable } from '@nestjs/common';
import { InjectEnv, InjectGatewayConfig } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import type { GatewayConfig } from '../config/gateway-config.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatRequest,
} from '../openai/chat-schema.js';
import { GatewayError } from '../openai/errors.js';
import {
  type ChatProvider,
  ProviderError,
  type StreamPart,
  type Usage,
} from '../providers/provider.js';
import { ProviderRegistry } from '../providers/provider-registry.js';
import { estimateInputTokens, estimateTokens } from '../providers/tokens.js';
import type { Tags } from '../tags/tags.js';
import { CallRecord } from './call-record.js';
import type { SseWriter } from './sse-writer.js';

export interface CallContext {
  requestId: string;
  tenantId: string;
  tags: Tags;
  /** Aborts when the client disconnects. */
  signal: AbortSignal;
}

/**
 * One chat request, from the app's call to the provider's answer, ending in
 * exactly one ledger row whatever happens on the way.
 */
@Injectable()
export class GatewayService {
  constructor(
    @InjectEnv() private readonly env: Env,
    @InjectGatewayConfig() private readonly config: GatewayConfig,
    @Inject(ProviderRegistry) private readonly providers: ProviderRegistry,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(PricingService) private readonly pricing: PricingService,
  ) {}

  async complete(
    ctx: CallContext,
    request: ChatRequest,
  ): Promise<{ completion: ChatCompletion; costNanos: number | null }> {
    const record = this.newRecord(ctx, request, false);
    try {
      const { provider, upstreamModel } = this.resolve(request.model);
      record.servedBy(provider.name, request.model);
      const signal = this.attemptSignal(ctx);
      const { completion, usage } = await provider.complete({
        upstreamModel,
        request,
        signal,
      });
      const row = record.finish({ status: 'ok', httpStatus: 200, usage });
      await this.write(row);
      return {
        completion: { ...completion, model: request.model },
        costNanos: row?.costNanos ?? null,
      };
    } catch (error) {
      const clientError = toClientError(error, ctx.signal);
      await this.write(record.finish(failure(clientError, ctx.signal)));
      throw clientError;
    }
  }

  async stream(
    ctx: CallContext,
    request: ChatRequest,
    out: SseWriter,
  ): Promise<void> {
    const record = this.newRecord(ctx, request, true);
    const includeUsage = request.stream_options?.include_usage === true;

    // Until the provider answers, an error is still a normal HTTP error.
    let parts: AsyncIterable<StreamPart>;
    try {
      const { provider, upstreamModel } = this.resolve(request.model);
      record.servedBy(provider.name, request.model);
      parts = await provider.stream({
        upstreamModel,
        request,
        signal: this.attemptSignal(ctx),
      });
    } catch (error) {
      const clientError = toClientError(error, ctx.signal);
      await this.write(record.finish(failure(clientError, ctx.signal)));
      throw clientError;
    }

    out.open({ 'x-gateway-request-id': ctx.requestId });
    let usage: Usage | undefined;
    let outputText = '';
    try {
      for await (const part of parts) {
        if (part.kind === 'chunk') {
          outputText += part.chunk.choices[0]?.delta.content ?? '';
          await out.send({ ...part.chunk, model: request.model });
        } else {
          usage = part.usage;
          if (includeUsage) await out.send(usageChunk(request.model, usage));
        }
      }
      out.done();
      await this.write(
        record.finish(
          usage
            ? { status: 'ok', httpStatus: 200, usage }
            : // Some providers don't report usage in streams: estimate, and say so.
              {
                status: 'ok',
                httpStatus: 200,
                usage: estimate(request, outputText),
                tokensEstimated: true,
              },
        ),
      );
    } catch {
      // The provider may still bill what it generated before the break, so
      // the ledger keeps an estimate instead of zero.
      const estimated = {
        usage: usage ?? estimate(request, outputText),
        tokensEstimated: usage === undefined,
      };
      if (ctx.signal.aborted) {
        await this.write(
          record.finish({
            status: 'client_closed',
            httpStatus: 499,
            errorCode: 'client_closed',
            ...estimated,
          }),
        );
        return;
      }
      out.fail({
        message: 'The provider stream ended early',
        type: 'upstream_error',
        code: 'stream_interrupted',
      });
      await this.write(
        record.finish({
          status: 'stream_cut',
          httpStatus: 200,
          errorCode: 'stream_interrupted',
          ...estimated,
        }),
      );
    }
  }

  private newRecord(
    ctx: CallContext,
    request: ChatRequest,
    streamed: boolean,
  ): CallRecord {
    return new CallRecord(
      ctx.requestId,
      ctx.tenantId,
      ctx.tags,
      request.model,
      streamed,
      (model, usage) => this.pricing.cost(model, usage),
    );
  }

  private attemptSignal(ctx: CallContext): AbortSignal {
    return AbortSignal.any([
      ctx.signal,
      AbortSignal.timeout(this.env.PROVIDER_TIMEOUT_MS),
    ]);
  }

  private async write(event: ReturnType<CallRecord['finish']>): Promise<void> {
    if (event) await this.ledger.record(event);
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

function estimate(request: ChatRequest, outputText: string): Usage {
  return {
    inputTokens: estimateInputTokens(request),
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: estimateTokens(outputText),
  };
}

/** OpenAI's format for stream usage: a last chunk with no choices. */
function usageChunk(model: string, usage: Usage): ChatCompletionChunk {
  const prompt =
    usage.inputTokens + usage.cachedInputTokens + usage.cacheWriteTokens;
  return {
    id: 'usage',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [],
    usage: {
      prompt_tokens: prompt,
      completion_tokens: usage.outputTokens,
      total_tokens: prompt + usage.outputTokens,
      prompt_tokens_details: { cached_tokens: usage.cachedInputTokens },
    },
  };
}

function failure(error: GatewayError, clientSignal: AbortSignal) {
  if (clientSignal.aborted)
    return {
      status: 'client_closed' as const,
      httpStatus: 499,
      errorCode: 'client_closed',
    };
  const refused =
    error.code !== 'upstream_error' &&
    error.code !== 'upstream_timeout' &&
    error.code !== 'upstream_rejected';
  return {
    status: refused ? ('rejected' as const) : ('error' as const),
    httpStatus: error.status,
    errorCode: error.code,
  };
}

/** What the client sees when a provider call fails before any answer. */
export function toClientError(
  error: unknown,
  clientSignal?: AbortSignal,
): GatewayError {
  if (error instanceof GatewayError) return error;
  if (error instanceof ProviderError) {
    if (
      error.kind === 'http' &&
      error.status !== undefined &&
      error.status >= 400 &&
      error.status < 500 &&
      ![408, 409, 429].includes(error.status)
    ) {
      // The request itself was bad (say, too long for the model): pass it on.
      return new GatewayError(
        error.status,
        'invalid_request_error',
        error.message,
        'upstream_rejected',
      );
    }
    if (
      error.kind === 'timeout' ||
      (error.kind === 'aborted' && !clientSignal?.aborted)
    ) {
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
