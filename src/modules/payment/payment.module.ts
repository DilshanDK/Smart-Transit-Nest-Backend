import { Module } from '@nestjs/common';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { StripeConnectService } from './services/stripe-connect.service';
import { PayHereService } from './services/payhere.service';
import { WalletLedgerService } from './services/wallet-ledger.service';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [NotificationsModule],
  controllers: [PaymentController],
  providers: [
    PaymentService,
    StripeConnectService,
    PayHereService,
    WalletLedgerService,
  ],
  exports: [
    PaymentService,
    WalletLedgerService,
    StripeConnectService,
    PayHereService,
  ],
})
export class PaymentModule {}
