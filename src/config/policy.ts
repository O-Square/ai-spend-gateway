import { loadPriceTable, type PriceTable } from '../pricing/prices.js';
import { unpricedModels } from '../pricing/pricing.service.js';
import type { Env } from './env.js';
import {
  type GatewayConfig,
  InvalidGatewayConfigError,
  loadGatewayConfig,
} from './gateway-config.js';

export interface Policy {
  config: GatewayConfig;
  prices: PriceTable;
}

/**
 * Loads the policy file and the price table, and checks them against each
 * other. Every problem stops the boot: a gateway with a model it can't price
 * would let spend through that no budget sees.
 */
export function loadPolicy(env: Env): Policy {
  const config = loadGatewayConfig(env.GATEWAY_CONFIG);
  const prices = loadPriceTable(env.PRICES_FILE);
  checkPolicy({ config, prices });
  return { config, prices };
}

export function checkPolicy({ config, prices }: Policy): void {
  const unpriced = unpricedModels(prices, config);
  if (unpriced.length > 0) {
    throw new InvalidGatewayConfigError(
      `Models without a price in the price table: ${unpriced.join(', ')}. Add them to ${'config/prices.json'} (or set priceAs).`,
    );
  }
}
