import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseGatewayConfig } from '../config/gateway-config.js';
import { parsePriceTable } from './prices.js';
import { unpricedModels } from './pricing.service.js';

const shipped = () =>
  parsePriceTable(JSON.parse(readFileSync('config/prices.json', 'utf8')));

describe('the price table', () => {
  it('is valid, dated, and cites a source per provider', () => {
    const table = shipped();
    expect(table.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const provider of Object.values(table.providers)) {
      expect(provider.source.length).toBeGreaterThan(0);
      expect(provider.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('prices every model in the shipped config', () => {
    const config = parseGatewayConfig(
      JSON.parse(readFileSync('config/gateway.json', 'utf8')),
    );
    expect(unpricedModels(shipped(), config)).toEqual([]);
  });

  it('refuses negative prices', () => {
    expect(() =>
      parsePriceTable({
        version: '2026-12-21',
        currency: 'USD',
        unit: 'USD per 1 million tokens',
        providers: {
          x: {
            source: 's',
            checked: '2026-12-21',
            models: { m: { input: -1, output: 1 } },
          },
        },
      }),
    ).toThrow(/input/);
  });

  it('finds Azure prices through priceAs', () => {
    const config = parseGatewayConfig({
      tenants: {},
      models: {
        'support-bot': {
          provider: 'azure',
          upstreamModel: 'my-deployment',
          priceAs: 'gpt-6-luna',
        },
      },
    });
    expect(unpricedModels(shipped(), config)).toEqual([]);
  });
});

describe('the real-providers example config', () => {
  it('is valid and every model in it has a price', () => {
    const config = parseGatewayConfig(
      JSON.parse(
        readFileSync('config/gateway.real-providers.example.json', 'utf8'),
      ),
    );
    expect(unpricedModels(shipped(), config)).toEqual([]);
  });
});
