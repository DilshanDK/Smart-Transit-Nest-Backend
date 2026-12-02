import { Module } from '@nestjs/common';
import { CompanyController } from './company.controller';
import { CompanyService } from './company.service';
import { PaymentModule } from '../payment/payment.module';
import { PayoutCronService } from './cron/payout.cron';

@Module({
  imports: [PaymentModule],
  controllers: [CompanyController],
  providers: [CompanyService, PayoutCronService],
  exports: [CompanyService, PayoutCronService],
})
export class CompanyModule {}
