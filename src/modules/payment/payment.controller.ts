import {
  Controller,
  Get,
  Post,
  Body,
  Req,
  UseGuards,
  Headers,
  BadRequestException,
  ForbiddenException,
  Logger,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import { StripeConnectService } from './services/stripe-connect.service';
import { WalletLedgerService } from './services/wallet-ledger.service';
import { PaymentService } from './payment.service';
import { CreateIntentDto } from './dtos/create-intent.dto';
import { SandboxCreditDto } from './dtos/sandbox-credit.dto';
import { CreatePayHereInitDto } from './dtos/create-payhere-init.dto';
import { PayHereWebhookPayload } from './services/payhere.service';

@Controller()
export class PaymentController {
  private readonly logger = new Logger(PaymentController.name);

  constructor(
    private readonly stripeService: StripeConnectService,
    private readonly walletService: WalletLedgerService,
    private readonly paymentService: PaymentService,
    private readonly configService: ConfigService,
  ) {}

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('passenger')
  @Get('payment/transactions')
  async getTransactions(@Req() req: any) {
    const passengerId = req.user.userId;
    return this.paymentService.getPassengerTransactions(passengerId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('driver')
  @Get('payment/driver/daily-summary')
  async getDriverDailySummary(@Req() req: any) {
    const driverId = req.user.userId;
    return this.paymentService.getDriverDailySummary(driverId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('company')
  @Get('payment/company/onboard')
  async onboardCompany(@Req() req: any) {
    const companyId = req.user.userId;
    return this.paymentService.createCompanyOnboardingLink(companyId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('passenger', 'company')
  @Post('payment/intent')
  @HttpCode(HttpStatus.OK)
  async createPaymentIntent(
    @Body() createIntentDto: CreateIntentDto,
    @Req() req: any,
  ) {
    const passengerId = req.user.userId;
    const { amount, currency, metadata } = createIntentDto;
    const intent = await this.paymentService.createPaymentIntent(
      amount,
      currency || 'lkr',
      metadata || {},
      passengerId,
    );
    return intent;
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('passenger')
  @Post('payment/payhere/init')
  @HttpCode(HttpStatus.OK)
  async initPayHerePayment(@Body() dto: CreatePayHereInitDto, @Req() req: any) {
    const passengerId = req.user.userId;
    return this.paymentService.initPayHereCheckout(
      passengerId,
      dto.amount,
      dto.currency || 'LKR',
      dto.platform || 'WEB',
    );
  }

  @Post('webhooks/payhere')
  @HttpCode(HttpStatus.OK)
  async handlePayHereWebhook(@Req() req: any) {
    const payload = (req.body || {}) as PayHereWebhookPayload;
    const outcome = await this.paymentService.handlePayHereWebhook(payload);
    return { received: true, ...outcome };
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('passenger')
  @Post('payment/sandbox-credit')
  async sandboxCredit(@Body() dto: SandboxCreditDto, @Req() req: any) {
    if (this.configService.get<string>('NODE_ENV') === 'production') {
      throw new ForbiddenException(
        'Sandbox credit endpoint is disabled in production',
      );
    }

    const passengerId = req.user.userId;
    await this.walletService.creditFromTopUp(
      passengerId,
      dto.amount,
      'sandbox_' + Date.now(),
    );
    return { success: true, amount: dto.amount };
  }

  @Post('webhooks/stripe')
  async handleStripeWebhook(
    @Req() req: any,
    @Headers('stripe-signature') signature: string,
  ) {
    if (!signature) {
      throw new BadRequestException('Missing stripe-signature header');
    }

    if (!req.rawBody) {
      throw new BadRequestException('Missing raw body');
    }

    let event;
    try {
      event = this.stripeService.constructWebhookEvent(req.rawBody, signature);
    } catch (err: any) {
      throw new BadRequestException(`Webhook Error: ${err.message}`);
    }

    // Handle the event
    switch (event.type) {
      case 'payment_intent.succeeded': {
        const paymentIntent = event.data.object;
        this.logger.log(
          `PaymentIntent for ${paymentIntent.amount} was successful!`,
        );

        const passengerId = paymentIntent.metadata?.passengerId;
        if (passengerId) {
          // Stripe amounts are in cents, so divide by 100
          await this.walletService.creditFromTopUp(
            passengerId,
            paymentIntent.amount / 100,
            paymentIntent.id,
          );
        } else {
          this.logger.warn(
            `No passengerId found in metadata for PaymentIntent ${paymentIntent.id}`,
          );
        }
        break;
      }
      case 'payment_intent.payment_failed': {
        const paymentIntent = event.data.object;
        this.logger.warn(
          `PaymentIntent ${paymentIntent.id} failed: ${paymentIntent.last_payment_error?.message || 'unknown reason'}`,
        );
        break;
      }
      case 'account.updated': {
        const account = event.data.object;
        const isOnboarded = Boolean(
          account?.charges_enabled && account?.payouts_enabled,
        );
        if (account?.id) {
          await this.walletService.syncStripeConnectAccount(
            account.id,
            isOnboarded,
          );
        }
        break;
      }
      case 'charge.refunded': {
        const charge = event.data.object;
        if (charge?.payment_intent) {
          await this.walletService.handleStripeChargeRefund(
            String(charge.payment_intent),
            Number(charge.amount_refunded ?? 0) / 100,
          );
        }
        break;
      }
      default:
        this.logger.log(`Unhandled event type ${event.type}`);
    }

    // Return a 200 response to acknowledge receipt of the event
    return { received: true };
  }
}
