import { Controller, Get, Module, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { GatewayError } from '../openai/errors.js';
import { periodOf } from '../budgets/budget.service.js';
import { reportAsCsv, reportAsText } from './format.js';
import { monthRange, ReportService } from './report.service.js';

@Controller('v1/reports')
export class ReportsController {
  constructor(private readonly reports: ReportService) {}

  /**
   * The caller's tenant, one month: GET /v1/reports/monthly?month=2026-12
   * Add &format=csv for a spreadsheet or &format=text for a quick read.
   */
  @Get('monthly')
  async monthly(
    @Req() req: Request,
    @Res() res: Response,
    @Query('month') month = periodOf(new Date()),
    @Query('format') format = 'json',
  ): Promise<void> {
    try {
      monthRange(month);
    } catch (error) {
      throw new GatewayError(
        400,
        'invalid_request_error',
        (error as Error).message,
        'invalid_month',
      );
    }
    const report = await this.reports.monthly(req.tenantId!, month);
    if (format === 'csv') {
      res.type('text/csv').send(reportAsCsv(report));
    } else if (format === 'text') {
      res.type('text/plain').send(reportAsText(report));
    } else {
      res.json(report);
    }
  }
}

@Module({ controllers: [ReportsController], providers: [ReportService] })
export class ReportsModule {}
