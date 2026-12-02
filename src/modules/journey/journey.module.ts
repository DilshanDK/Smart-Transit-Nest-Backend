import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JourneyController } from './journey.controller';
import { JourneyService } from './journey.service';
import { PaymentModule } from '../payment/payment.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [PaymentModule, NotificationsModule, JwtModule.register({})],
  controllers: [JourneyController],
  providers: [JourneyService],
  exports: [JourneyService],
})
export class JourneyModule {}
