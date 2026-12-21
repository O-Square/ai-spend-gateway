import { describe, expect, it } from 'vitest';
import { parseGatewayConfig } from '../config/gateway-config.js';
import { downgrade, route } from './route.js';

const config = parseGatewayConfig({
  tenants: {},
  models: {
    small: { provider: 'fake' },
    mid: { provider: 'fake', downgradeTo: 'small', fallbacks: ['mid-backup'] },
    'mid-backup': { provider: 'fake-backup' },
    large: {
      provider: 'fake',
      downgradeTo: 'mid',
      fallbacks: ['large-backup'],
    },
    'large-backup': { provider: 'fake-backup' },
  },
  routing: {
    tasks: {
      simple: ['small'],
      standard: ['mid', 'mid-backup'],
      hard: ['large', 'large-backup'],
    },
    taskByFeature: { 'ticket-tags': 'simple', 'contract-review': 'hard' },
  },
});

describe('route', () => {
  it('sends auto calls to the task named in the header', () => {
    expect(
      route(config, { model: 'auto', taskHeader: 'hard', feature: 'x' }),
    ).toEqual({
      task: 'hard',
      candidates: ['large', 'large-backup'],
    });
  });

  it('falls back to the feature\u2019s usual task, then the default', () => {
    expect(route(config, { model: 'auto', feature: 'ticket-tags' }).task).toBe(
      'simple',
    );
    expect(
      route(config, { model: 'auto', feature: 'something-new' }).task,
    ).toBe('standard');
  });

  it('lets the header win over the feature default', () => {
    expect(
      route(config, {
        model: 'auto',
        taskHeader: 'simple',
        feature: 'contract-review',
      }).task,
    ).toBe('simple');
  });

  it('keeps an explicitly named model, followed by its own fallbacks', () => {
    expect(
      route(config, { model: 'large', taskHeader: 'simple', feature: 'x' }),
    ).toEqual({
      task: null,
      candidates: ['large', 'large-backup'],
    });
  });

  it('refuses an unknown task and an unknown model', () => {
    expect(() =>
      route(config, { model: 'auto', taskHeader: 'urgent', feature: 'x' }),
    ).toThrow(/Invalid X-Gateway-Task/);
    expect(() => route(config, { model: 'gpt-9', feature: 'x' })).toThrow(
      /not available/,
    );
  });

  it('refuses auto when no routing rules exist', () => {
    const bare = parseGatewayConfig({
      tenants: {},
      models: { small: { provider: 'fake' } },
    });
    expect(() => route(bare, { model: 'auto', feature: 'x' })).toThrow(
      /no routing rules/,
    );
  });
});

describe('downgrade', () => {
  it('moves auto work one task down', () => {
    expect(downgrade(config, { task: 'hard', candidates: ['large'] })).toEqual({
      task: 'standard',
      candidates: ['mid', 'mid-backup'],
    });
  });

  it('stays put at the bottom', () => {
    const simple = { task: 'simple' as const, candidates: ['small'] };
    expect(downgrade(config, simple)).toBe(simple);
  });

  it('follows downgradeTo for named models', () => {
    expect(
      downgrade(config, { task: null, candidates: ['large', 'large-backup'] }),
    ).toEqual({
      task: null,
      candidates: ['mid', 'mid-backup'],
    });
  });
});

describe('routing config checks', () => {
  it('refuses a task list naming a model outside the catalog', () => {
    expect(() =>
      parseGatewayConfig({
        tenants: {},
        models: { small: { provider: 'fake' } },
        routing: {
          tasks: { simple: ['small'], standard: ['small'], hard: ['huge'] },
        },
      }),
    ).toThrow(/routing.tasks.hard: 'huge' is not in the catalog/);
  });

  it('reserves the name auto', () => {
    expect(() =>
      parseGatewayConfig({
        tenants: {},
        models: { auto: { provider: 'fake' } },
      }),
    ).toThrow(/reserved/);
  });
});
