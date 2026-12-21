import type { IncomingHttpHeaders } from 'node:http';
import { GatewayError } from '../openai/errors.js';

/**
 * Who a call is for, sent by the app as headers on every request:
 *
 *   X-Gateway-Team: support
 *   X-Gateway-Feature: reply-drafts
 *   X-Gateway-Customer: cus_123
 *
 * Headers, not body fields, so the request body stays exactly what the
 * provider expects, and any OpenAI SDK can set them as default headers.
 */
export interface Tags {
  team: string;
  feature: string;
  customer: string | null;
}

export const TAG_HEADERS = {
  team: 'x-gateway-team',
  feature: 'x-gateway-feature',
  customer: 'x-gateway-customer',
} as const;

export type TagName = keyof typeof TAG_HEADERS;

/**
 * Short identifiers only. This also keeps personal data out of the ledger:
 * an email address or a name with a space is not a valid tag, so
 * "customer: jane.doe@example.com" fails here instead of being stored.
 */
const TAG_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

export const UNTAGGED = 'untagged';

export interface TagRules {
  /** Tags a request must carry. A call nobody owns is how the bill got lost. */
  required: TagName[];
  /** If set, the only teams this tenant accepts. Catches typos like "suport". */
  teams?: string[];
}

export function parseTags(headers: IncomingHttpHeaders, rules: TagRules): Tags {
  const read = (name: TagName): string | undefined => {
    const raw = headers[TAG_HEADERS[name]];
    const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    if (value === undefined || value === '') {
      if (rules.required.includes(name)) {
        throw new GatewayError(
          400,
          'invalid_request_error',
          `Missing tag: send the ${TAG_HEADERS[name]} header`,
          'missing_tag',
        );
      }
      return undefined;
    }
    if (!TAG_VALUE.test(value)) {
      throw new GatewayError(
        400,
        'invalid_request_error',
        `Invalid ${TAG_HEADERS[name]}: use up to 64 letters, digits, '.', '_', ':' or '-' (no personal data)`,
        'invalid_tag',
      );
    }
    return value;
  };

  const team = read('team') ?? UNTAGGED;
  if (rules.teams && team !== UNTAGGED && !rules.teams.includes(team)) {
    throw new GatewayError(
      400,
      'invalid_request_error',
      `Unknown team '${team}'`,
      'unknown_team',
    );
  }
  return {
    team,
    feature: read('feature') ?? UNTAGGED,
    customer: read('customer') ?? null,
  };
}
