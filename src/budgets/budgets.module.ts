import { Controller, Get, Global, Module, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AlertService } from '../alerts/alert.service.js';
import { BudgetRepository } from './budget.repository.js';
import { BudgetService } from './budget.service.js';

@Controller('v1/budgets')
export class BudgetsController {
  constructor(private readonly budgets: BudgetService) {}

  /** This month's spend against every budget of the caller's tenant. */
  @Get()
  async list(@Req() req: Request) {
    return { data: await this.budgets.status(req.tenantId!) };
  }
}

@Global()
@Module({
  controllers: [BudgetsController],
  providers: [BudgetRepository, BudgetService, AlertService],
  exports: [BudgetService, AlertService],
})
export class BudgetsModule {}
