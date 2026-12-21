import { type DynamicModule, Module } from '@nestjs/common';
import type { PriceTable } from './prices.js';
import { PRICE_TABLE, PricingService } from './pricing.service.js';

@Module({})
export class PricingModule {
  static forRoot(table: PriceTable): DynamicModule {
    return {
      module: PricingModule,
      global: true,
      providers: [
        { provide: PRICE_TABLE, useValue: structuredClone(table) },
        PricingService,
      ],
      exports: [PricingService, PRICE_TABLE],
    };
  }
}
