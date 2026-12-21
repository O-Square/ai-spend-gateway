import { Controller, Get } from '@nestjs/common';
import { Public } from '../auth/public.decorator.js';

@Public()
@Controller('health')
export class HealthController {
  /**
   * Liveness only: is the process up? It checks no dependency, so a database
   * or provider blip never makes the orchestrator restart healthy gateways.
   */
  @Get()
  live() {
    return { status: 'ok' };
  }
}
