import { Inject, Injectable } from '@nestjs/common';
import { InjectGatewayConfig } from '../config/config.module.js';
import type { GatewayConfig } from '../config/gateway-config.js';
import type { Usage } from '../providers/provider.js';
import { costNanos } from './cost.js';
import type { ModelPrice, PriceTable } from './prices.js';

export const PRICE_TABLE = Symbol('PRICE_TABLE');

export interface Priced {
  costNanos: number;
  priceVersion: string;
}

/** Prices calls with the dated price table. */
@Injectable()
export class PricingService {
  constructor(
    @Inject(PRICE_TABLE) private readonly table: PriceTable,
    @InjectGatewayConfig() private readonly config: GatewayConfig,
  ) {}

  get version(): string {
    return this.table.version;
  }

  /** The price of a catalog model. */
  priceOf(model: string): ModelPrice | undefined {
    return priceOf(this.table, this.config, model);
  }

  cost(model: string, usage: Usage): Priced | undefined {
    const price = this.priceOf(model);
    return price
      ? { costNanos: costNanos(usage, price), priceVersion: this.table.version }
      : undefined;
  }
}

/**
 * Where a catalog model's price lives: under its provider, by `priceAs`
 * (for Azure deployments, whose names are yours), else by its upstream name.
 */
export function priceOf(
  table: PriceTable,
  config: GatewayConfig,
  model: string,
): ModelPrice | undefined {
  const entry = config.models[model];
  if (!entry) return undefined;
  const key = entry.priceAs ?? entry.upstreamModel ?? model;
  return table.providers[entry.provider]?.models[key];
}

/**
 * Every model in the catalog must have a price. A model the gateway can't
 * price is a model no budget can limit, so the gateway refuses to start.
 */
export function unpricedModels(
  table: PriceTable,
  config: GatewayConfig,
): string[] {
  return Object.keys(config.models).filter(
    (model) => !priceOf(table, config, model),
  );
}
