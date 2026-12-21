import { Inject, Injectable } from '@nestjs/common';
import { BudgetService, type Reservation } from '../budgets/budget.service.js';
import { applyLimits } from '../budgets/limits.js';
import { InjectEnv, InjectGatewayConfig } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import type { GatewayConfig } from '../config/gateway-config.js';
import { LedgerService } from '../ledger/ledger.service.js';
import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatRequest,
} from '../openai/chat-schema.js';
import { GatewayError } from '../openai/errors.js';
import { PricingService } from '../pricing/pricing.service.js';
import {
  type ChatProvider,
  ProviderError,
  type StreamPart,
  type Usage,
} from '../providers/provider.js';
import { ProviderRegistry } from '../providers/provider-registry.js';
import { estimateInputTokens, estimateTokens } from '../providers/tokens.js';
import { downgrade, type Route, route } from '../routing/route.js';
import type { Tags } from '../tags/tags.js';
import { CallRecord, type CallStatus } from './call-record.js';
import type { SseWriter } from './sse-writer.js';

export interface CallContext {
  requestId: string;
  tenantId: string;
  tags: Tags;
  /** X-Gateway-Task, for `auto` calls. */
  taskHeader?: string;
  /** Aborts when the client disconnects. */
  signal: AbortSignal;
}

/** A call that passed every check and is ready to go to a provider. */
interface PreparedCall {
  record: CallRecord;
  provider: ChatProvider;
  upstreamModel: string;
  /** The catalog model that will serve it (after a downgrade, the cheaper one). */
  model: string;
  /** Where routing sent it: the primary and its fallbacks. */
  route: Route;
  /** The request as it will leave: limits applied. */
  request: ChatRequest;
  reservation: Reservation;
  /** Headers that tell the app what the gateway did. */
  headers: Record<string, string>;
}

interface Outcome {
  status: CallStatus;
  httpStatus: number;
  errorCode?: string | null;
  usage?: Usage;
  tokensEstimated?: boolean;
}

/**
 * One chat request, from the app's call to the provider's answer.
 *
 * Before the call: token limits, then the budget check (which may switch to
 * a cheaper model or refuse). After it, whatever happened: the budget is
 * settled with the real cost and exactly one ledger row is written.
 */
@Injectable()
export class GatewayService {
  constructor(
    @InjectEnv() private readonly env: Env,
    @InjectGatewayConfig() private readonly config: GatewayConfig,
    @Inject(ProviderRegistry) private readonly providers: ProviderRegistry,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(PricingService) private readonly pricing: PricingService,
    @Inject(BudgetService) private readonly budgets: BudgetService,
  ) {}

  async complete(
    ctx: CallContext,
    request: ChatRequest,
  ): Promise<{
    completion: ChatCompletion;
    costNanos: number | null;
    headers: Record<string, string>;
  }> {
    const call = await this.begin(ctx, request, false);
    try {
      const { completion, usage } = await call.provider.complete({
        upstreamModel: call.upstreamModel,
        request: call.request,
        signal: this.attemptSignal(ctx),
      });
      const row = await this.end(call, {
        status: 'ok',
        httpStatus: 200,
        usage,
      });
      return {
        completion: { ...completion, model: call.model },
        costNanos: row?.costNanos ?? null,
        headers: call.headers,
      };
    } catch (error) {
      const clientError = toClientError(error, ctx.signal);
      await this.end(call, failure(clientError, ctx.signal));
      throw clientError;
    }
  }

  async stream(
    ctx: CallContext,
    request: ChatRequest,
    out: SseWriter,
  ): Promise<void> {
    const call = await this.begin(ctx, request, true);
    const includeUsage = request.stream_options?.include_usage === true;

    // Until the provider answers, an error is still a normal HTTP error.
    let parts: AsyncIterable<StreamPart>;
    try {
      parts = await call.provider.stream({
        upstreamModel: call.upstreamModel,
        request: call.request,
        signal: this.attemptSignal(ctx),
      });
    } catch (error) {
      const clientError = toClientError(error, ctx.signal);
      await this.end(call, failure(clientError, ctx.signal));
      throw clientError;
    }

    out.open(call.headers);
    let usage: Usage | undefined;
    let outputText = '';
    try {
      for await (const part of parts) {
        if (part.kind === 'chunk') {
          outputText += part.chunk.choices[0]?.delta.content ?? '';
          await out.send({ ...part.chunk, model: call.model });
        } else {
          usage = part.usage;
          if (includeUsage) await out.send(usageChunk(call.model, usage));
        }
      }
      out.done();
      // Some providers don't report usage in streams: estimate, and say so.
      await this.end(call, {
        status: 'ok',
        httpStatus: 200,
        usage: usage ?? estimate(call.request, outputText),
        tokensEstimated: usage === undefined,
      });
    } catch {
      // The provider may still bill what it generated before the break, so
      // the ledger keeps an estimate instead of zero.
      const spent = {
        usage: usage ?? estimate(call.request, outputText),
        tokensEstimated: usage === undefined,
      };
      if (ctx.signal.aborted) {
        await this.end(call, {
          status: 'client_closed',
          httpStatus: 499,
          errorCode: 'client_closed',
          ...spent,
        });
        return;
      }
      out.fail({
        message: 'The provider stream ended early',
        type: 'upstream_error',
        code: 'stream_interrupted',
      });
      await this.end(call, {
        status: 'stream_cut',
        httpStatus: 200,
        errorCode: 'stream_interrupted',
        ...spent,
      });
    }
  }

  /**
   * Every check before a provider is called. A refusal here is recorded in
   * the ledger like any other outcome, then thrown.
   */
  private async begin(
    ctx: CallContext,
    original: ChatRequest,
    streamed: boolean,
  ): Promise<PreparedCall> {
    const record = new CallRecord(
      ctx.requestId,
      ctx.tenantId,
      ctx.tags,
      original.model,
      streamed,
      (model, usage) => this.pricing.cost(model, usage),
    );
    const headers: Record<string, string> = {
      'x-gateway-request-id': ctx.requestId,
    };
    try {
      let where = route(this.config, {
        model: original.model,
        taskHeader: ctx.taskHeader,
        feature: ctx.tags.feature,
      });
      const tenant = this.config.tenants[ctx.tenantId]!;
      const { request, maxOutputTokens, inputTokens } = applyLimits(
        original,
        tenant.limits,
      );

      const budget = await this.budgets.check({
        tenantId: ctx.tenantId,
        tags: ctx.tags,
        // Budgets are checked on the price of the model routing picked.
        model: where.candidates[0]!,
        inputTokens,
        maxOutputTokens,
      });
      if (budget.action === 'reject') {
        throw new GatewayError(
          429,
          'budget_exceeded',
          `The ${budget.blockedBy} budget for this month is used up. Its owner can raise it.`,
          'budget_exceeded',
          // OpenAI SDKs retry 429s unless told not to. Waiting won't help here.
          { 'x-should-retry': 'false' },
        );
      }
      if (budget.action === 'downgrade') {
        const cheaper = downgrade(this.config, where);
        if (cheaper !== where) {
          record.downgraded = true;
          headers['x-gateway-downgraded-from'] = where.candidates[0]!;
          where = cheaper;
        }
      }
      const model = where.candidates[0]!;
      record.task = where.task;
      if (where.task) headers['x-gateway-task'] = where.task;
      headers['x-gateway-model'] = model;

      const { provider, upstreamModel } = this.resolve(model);
      record.servedBy(provider.name, model);
      return {
        record,
        provider,
        upstreamModel,
        model,
        route: where,
        request,
        reservation: budget.reservation,
        headers,
      };
    } catch (error) {
      const refusal = toClientError(error, ctx.signal);
      await this.write(record, failure(refusal, ctx.signal));
      throw refusal;
    }
  }

  /** Settles the budget and writes the ledger row. */
  private async end(call: PreparedCall, outcome: Outcome) {
    const row = await this.write(call.record, outcome);
    await this.budgets.settle(call.reservation, row?.costNanos ?? 0);
    return row;
  }

  private async write(record: CallRecord, outcome: Outcome) {
    const row = record.finish(outcome);
    if (row) await this.ledger.record(row);
    return row;
  }

  private attemptSignal(ctx: CallContext): AbortSignal {
    return AbortSignal.any([
      ctx.signal,
      AbortSignal.timeout(this.env.PROVIDER_TIMEOUT_MS),
    ]);
  }

  private catalogEntry(model: string) {
    const entry = this.config.models[model];
    if (!entry) {
      throw new GatewayError(
        404,
        'not_found_error',
        `Model '${model}' is not available on this gateway`,
        'model_not_found',
      );
    }
    return entry;
  }

  private resolve(model: string): {
    provider: ChatProvider;
    upstreamModel: string;
  } {
    const entry = this.catalogEntry(model);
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

const PROVIDER_FAILURES = new Set([
  'upstream_error',
  'upstream_timeout',
  'upstream_rejected',
]);

function failure(error: GatewayError, clientSignal: AbortSignal): Outcome {
  if (clientSignal.aborted) {
    return {
      status: 'client_closed',
      httpStatus: 499,
      errorCode: 'client_closed',
    };
  }
  return {
    status: PROVIDER_FAILURES.has(error.code ?? '') ? 'error' : 'rejected',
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
