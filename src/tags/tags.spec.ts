import { describe, expect, it } from 'vitest';
import { parseTags, type TagRules } from './tags.js';

const rules: TagRules = { required: ['team', 'feature'] };

describe('parseTags', () => {
  it('reads team, feature and customer from headers', () => {
    expect(
      parseTags(
        {
          'x-gateway-team': 'support',
          'x-gateway-feature': 'reply-drafts',
          'x-gateway-customer': 'cus_42',
        },
        rules,
      ),
    ).toEqual({ team: 'support', feature: 'reply-drafts', customer: 'cus_42' });
  });

  it('refuses a request without a required tag', () => {
    expect(() => parseTags({ 'x-gateway-team': 'support' }, rules)).toThrow(
      /x-gateway-feature/,
    );
  });

  it('marks optional tags that are missing as untagged', () => {
    expect(parseTags({}, { required: [] })).toEqual({
      team: 'untagged',
      feature: 'untagged',
      customer: null,
    });
  });

  it.each([
    'jane.doe@example.com',
    'Jane Doe',
    'a'.repeat(65),
    '-leading-dash',
  ])('refuses %j as a tag', (value) => {
    expect(() =>
      parseTags(
        {
          'x-gateway-team': 'support',
          'x-gateway-feature': 'x',
          'x-gateway-customer': value,
        },
        rules,
      ),
    ).toThrow(/no personal data/);
  });

  it('refuses a team the tenant does not know', () => {
    expect(() =>
      parseTags(
        { 'x-gateway-team': 'suport', 'x-gateway-feature': 'x' },
        { ...rules, teams: ['support'] },
      ),
    ).toThrow(/Unknown team 'suport'/);
  });
});
