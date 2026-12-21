/**
 * An error the gateway answers with, in OpenAI's error format, so client
 * SDKs surface it the same way they surface errors from OpenAI itself:
 * `{ "error": { "message", "type", "code", "param" } }`.
 */
export class GatewayError extends Error {
  override name = 'GatewayError';

  constructor(
    readonly status: number,
    readonly type: GatewayErrorType,
    message: string,
    readonly code: string | null = null,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }

  toBody() {
    return {
      error: {
        message: this.message,
        type: this.type,
        code: this.code,
        param: null,
      },
    };
  }
}

export type GatewayErrorType =
  | 'invalid_request_error'
  | 'authentication_error'
  | 'permission_error'
  | 'not_found_error'
  | 'rate_limit_error'
  | 'budget_exceeded'
  | 'upstream_error'
  | 'api_error';
