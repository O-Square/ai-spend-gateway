import { Inject, Injectable } from '@nestjs/common';
import { BudgetService, type Reservation } from '../budgets/budget.service.js';
import { applyLimits } from '../budgets/limits.js';
import { InjectEnv, InjectGatewayConfig } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import type { GatewayConfig } from '../config/gateway-config.js';
import { ContentLogService } from '../ledger/content-log.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { maskRequest, restoreCompletion } from '../masking/mask-request.js';
import { Masker } from '../masking/masker.js';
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
import { ResilienceService } from '../resilience/resilience.service.js';
import { classify, retryDelay } from '../resilience/retry.js';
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
  ctx: CallContext;
  record: CallRecord;
  /** Where routing sent it: the primary and its fallbacks. */
  route: Route;
  /** The request as it will leave: limits applied, personal data masked. */
  request: ChatRequest;
  /** Holds this request's placeholder mapping, to restore the answer. */
  masker: Masker;
  reservation: Reservation;
  /** Headers that tell the app what the gateway did. */
  headers: Record<string, string>;
}

/** One provider and model to try. */
interface Target {
  model: string;
  provider: ChatProvider;
  upstreamModel: string;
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
 * Before the call: routing, token limits, then the budget check (which may
 * move the call to a cheaper route or refuse it). During: the route's
 * models in order, each with retries, behind a circuit breaker. After,
 * whatever happened: the budget is settled with the real cost and exactly
 * one ledger row is written.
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
    @Inject(ResilienceService) private readonly resilience: ResilienceService,
    @Inject(ContentLogService) private readonly contentLog: ContentLogService,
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
      const {
        result: { completion, usage },
        target,
      } = await this.withFallback(call, (t, signal) =>
        t.provider.complete({
          upstreamModel: t.upstreamModel,
          request: call.request,
          signal,
        }),
      );
      const row = await this.end(call, {
        status: 'ok',
        httpStatus: 200,
        usage,
      });
      await this.logContent(
        call,
        completion.choices[0]?.message.content ?? null,
      );
      return {
        completion: restoreCompletion(
          { ...completion, model: target.model },
          call.masker,
        ),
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

    // Retries and fallbacks are possible until the provider starts
    // answering. Once the first chunk has gone to the client, a second
    // provider would start the answer over: no more retries after that.
    let parts: AsyncIterable<StreamPart>;
    let model: string;
    try {
      const opened = await this.withFallback(call, (t, signal) =>
        t.provider.stream({
          upstreamModel: t.upstreamModel,
          request: call.request,
          signal,
        }),
      );
      parts = opened.result;
      model = opened.target.model;
    } catch (error) {
      const clientError = toClientError(error, ctx.signal);
      await this.end(call, failure(clientError, ctx.signal));
      throw clientError;
    }

    out.open(call.headers);
    let usage: Usage | undefined;
    let outputText = '';
    // Placeholders can arrive split across chunks; the restorer holds back
    // a possible half placeholder until the next chunk settles it.
    const restorer =
      call.masker.count > 0 ? call.masker.streamRestorer() : null;
    try {
      for await (const part of parts) {
        if (part.kind === 'chunk') {
          const choice = part.chunk.choices[0];
          const content = choice?.delta.content ?? '';
          outputText += content;
          if (restorer && choice?.finish_reason) {
            const rest = restorer.flush();
            if (rest)
              await out.send(withContent(part.chunk, model, rest, null));
          }
          await out.send(
            restorer && content
              ? withContent(part.chunk, model, restorer.push(content))
              : { ...part.chunk, model },
          );
        } else {
          usage = part.usage;
          if (includeUsage) await out.send(usageChunk(model, usage));
        }
      }
      const rest = restorer?.flush();
      if (rest) await out.send(contentOnlyChunk(model, rest));
      out.done();
      await this.logContent(call, outputText);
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
   * Tries the route's models in order. Each gets its first attempt plus up
   * to `maxRetries` retries for failures worth retrying, paused with jittered
   * backoff and paid for from the provider's retry budget. A provider whose
   * circuit breaker is open is skipped without a call.
   */
  private async withFallback<T>(
    call: PreparedCall,
    run: (target: Target, signal: AbortSignal) => Promise<T>,
  ): Promise<{ result: T; target: Target }> {
    const { settings, clock } = this.resilience;
    let lastError: unknown;
    let skippedOpen = 0;
    let shortestWait = Infinity;

    for (const [index, model] of call.route.candidates.entries()) {
      const target = this.target(model);
      if (!target) {
        lastError = providerUnavailable(model);
        continue;
      }
      const breaker = this.resilience.breaker(target.provider.name);
      const retryBudget = this.resilience.retryBudget(target.provider.name);
      if (!breaker.tryAcquire()) {
        skippedOpen += 1;
        shortestWait = Math.min(shortestWait, breaker.retryInMs);
        continue;
      }
      retryBudget.onRequest();

      for (let attempt = 0; ; attempt++) {
        call.record.attempts += 1;
        call.record.servedBy(target.provider.name, model);
        try {
          const result = await run(target, this.attemptSignal(call.ctx));
          breaker.onSuccess();
          call.record.fallback = index > 0;
          call.headers['x-gateway-model'] = model;
          if (index > 0) call.headers['x-gateway-fallback'] = 'true';
          return { result, target };
        } catch (error) {
          lastError = error;
          const action = classify(error);
          if (action === 'fail') {
            // The provider answered, the request was the problem: it's healthy.
            if (error instanceof ProviderError && error.kind === 'http') {
              breaker.onSuccess();
            }
            throw error;
          }
          breaker.onFailure();
          if (action === 'fallback') break;
          const delay =
            attempt < settings.maxRetries
              ? retryDelay(attempt, error, settings, () => clock.random())
              : undefined;
          if (delay === undefined) break;
          if (!retryBudget.tryRetry() || !breaker.tryAcquire()) break;
          await clock.sleep(delay, call.ctx.signal);
        }
      }
    }

    if (lastError === undefined && skippedOpen > 0) {
      throw new GatewayError(
        503,
        'upstream_error',
        'Every provider for this request is failing; the gateway is giving them a rest',
        'providers_unavailable',
        { 'retry-after': String(Math.max(1, Math.ceil(shortestWait / 1000))) },
      );
    }
    throw lastError;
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
      const limited = applyLimits(original, tenant.limits);
      const { maxOutputTokens, inputTokens } = limited;
      // Personal data out, placeholders in, before anything leaves.
      const masker = new Masker(tenant.masking);
      const request = maskRequest(limited.request, masker);
      record.maskedEntities = masker.count;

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
      record.task = where.task;
      if (where.task) headers['x-gateway-task'] = where.task;
      return {
        ctx,
        record,
        route: where,
        request,
        masker,
        reservation: budget.reservation,
        headers,
      };
    } catch (error) {
      const refusal = toClientError(error, ctx.signal);
      await this.write(record, failure(refusal, ctx.signal));
      throw refusal;
    }
  }

  /** Stores the masked prompt and answer, for tenants that opted in. */
  private async logContent(call: PreparedCall, answer: string | null) {
    await this.contentLog.record({
      tenantId: call.ctx.tenantId,
      requestId: call.ctx.requestId,
      messages: call.request.messages,
      answer,
    });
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

  /** Each attempt gets its own timeout; the client hanging up stops them all. */
  private attemptSignal(ctx: CallContext): AbortSignal {
    return AbortSignal.any([
      ctx.signal,
      AbortSignal.timeout(this.env.PROVIDER_TIMEOUT_MS),
    ]);
  }

  /** The provider for a catalog model, or undefined if it has no key. */
  private target(model: string): Target | undefined {
    const entry = this.config.models[model];
    const provider = entry && this.providers.get(entry.provider);
    if (!entry || !provider) return undefined;
    return { model, provider, upstreamModel: entry.upstreamModel ?? model };
  }
}

function providerUnavailable(model: string): GatewayError {
  return new GatewayError(
    503,
    'api_error',
    `The provider for '${model}' is not configured`,
    'provider_unavailable',
  );
}

/** A copy of a chunk with its content replaced (restored). */
function withContent(
  chunk: ChatCompletionChunk,
  model: string,
  content: string,
  finish?: null,
): ChatCompletionChunk {
  const [first, ...rest] = chunk.choices;
  return {
    ...chunk,
    model,
    choices: first
      ? [
          {
            ...first,
            delta: { ...first.delta, content },
            ...(finish === null ? { finish_reason: null } : {}),
          },
          ...rest,
        ]
      : [],
  };
}

function contentOnlyChunk(model: string, content: string): ChatCompletionChunk {
  return {
    id: 'restore',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  };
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
  'providers_unavailable',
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
      ![401, 403, 404, 408, 409, 429].includes(error.status)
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
  if (error instanceof DOMException) {
    // Our own attempt timeout, or the client hanging up during a backoff.
    return error.name === 'TimeoutError'
      ? new GatewayError(
          504,
          'upstream_error',
          'Provider timed out',
          'upstream_timeout',
        )
      : new GatewayError(
          499,
          'api_error',
          'Client closed the request',
          'client_closed',
        );
  }
  if (clientSignal?.aborted) {
    return new GatewayError(
      499,
      'api_error',
      'Client closed the request',
      'client_closed',
    );
  }
  throw error;
}
