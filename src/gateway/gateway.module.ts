import { Module } from '@nestjs/common';
import { ChatController } from './chat.controller.js';
import { GatewayService } from './gateway.service.js';

@Module({
  controllers: [ChatController],
  providers: [GatewayService],
})
export class GatewayModule {}
