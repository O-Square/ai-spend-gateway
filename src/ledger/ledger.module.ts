import { Global, Module } from '@nestjs/common';
import { ContentLogService } from './content-log.service.js';
import { LedgerService } from './ledger.service.js';

@Global()
@Module({
  providers: [LedgerService, ContentLogService],
  exports: [LedgerService, ContentLogService],
})
export class LedgerModule {}
