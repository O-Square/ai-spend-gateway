import type { PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { GatewayError } from '../openai/errors.js';

/**
 * Validates a body with a zod schema: `@Body(new ZodValidationPipe(schema))`.
 * The handler gets the parsed, typed value. Errors use OpenAI's format.
 */
export class ZodValidationPipe<S extends z.ZodType> implements PipeTransform<
  unknown,
  z.infer<S>
> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.infer<S> {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data;
    const message = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
      .join('; ');
    throw new GatewayError(
      400,
      'invalid_request_error',
      message,
      'invalid_request',
    );
  }
}
