import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = Symbol('isPublic');

/** Opens a route to callers without a gateway key. Use for health checks only. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
