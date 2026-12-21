import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { InjectGatewayConfig } from '../config/config.module.js';
import type { GatewayConfig } from '../config/gateway-config.js';
import { GatewayError } from '../openai/errors.js';
import { bearerKey, hashApiKey } from './api-keys.js';
import { IS_PUBLIC } from './public.decorator.js';

declare module 'express' {
  interface Request {
    /** The tenant whose key made this request. Set by AuthGuard. */
    tenantId?: string;
  }
}

/**
 * Every route needs a gateway key unless marked @Public(). The key decides
 * the tenant, so one company's apps can't spend another's budget or read its
 * reports. Provider keys stay inside the gateway and are never handed out.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly tenantByKeyHash: Map<string, string>;

  constructor(
    private readonly reflector: Reflector,
    @InjectGatewayConfig() config: GatewayConfig,
  ) {
    this.tenantByKeyHash = new Map(
      Object.entries(config.tenants).flatMap(([tenant, { apiKeySha256 }]) =>
        apiKeySha256.map((hash) => [hash, tenant] as const),
      ),
    );
  }

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const key = bearerKey(req.headers.authorization);
    if (!key) {
      throw new GatewayError(
        401,
        'authentication_error',
        'Missing gateway key: send Authorization: Bearer <key>',
        'missing_api_key',
      );
    }
    // We look up the hash, not the key: the config only holds hashes.
    const tenantId = this.tenantByKeyHash.get(hashApiKey(key));
    if (!tenantId) {
      throw new GatewayError(
        401,
        'authentication_error',
        'Invalid gateway key',
        'invalid_api_key',
      );
    }
    req.tenantId = tenantId;
    return true;
  }
}
