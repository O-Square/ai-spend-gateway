import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { GatewayError } from '../openai/errors.js';

/**
 * Every error leaves the gateway in OpenAI's format. Unknown errors become a
 * plain 500: the details go to the log, never to the client.
 */
@Catch()
export class OpenAIErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const error = toGatewayError(exception);
    if (error.status >= 500 && !(exception instanceof GatewayError)) {
      this.logger.error(
        exception instanceof Error
          ? (exception.stack ?? exception.message)
          : String(exception),
      );
    }
    // A stream that already started can't change its status code.
    if (res.headersSent) {
      res.end();
      return;
    }
    for (const [name, value] of Object.entries(error.headers))
      res.setHeader(name, value);
    res.status(error.status).json(error.toBody());
  }
}

function toGatewayError(exception: unknown): GatewayError {
  if (exception instanceof GatewayError) return exception;
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const type =
      status === 404
        ? 'not_found_error'
        : status < 500
          ? 'invalid_request_error'
          : 'api_error';
    return new GatewayError(status, type, httpMessage(exception));
  }
  return new GatewayError(500, 'api_error', 'Internal error in the gateway');
}

function httpMessage(exception: HttpException): string {
  const body = exception.getResponse();
  if (typeof body === 'string') return body;
  const message = (body as { message?: unknown }).message;
  if (Array.isArray(message)) return message.join('; ');
  return typeof message === 'string' ? message : exception.message;
}
