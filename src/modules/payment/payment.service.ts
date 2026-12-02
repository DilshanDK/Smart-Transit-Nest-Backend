import { BadRequestException, Injectable, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../core/database/prisma.service';
import { StripeConnectService } from './services/stripe-connect.service';
import {
  PayHereService,
  PayHereWebhookPayload,
} from './services/payhere.service';
import { WalletLedgerService } from './services/wallet-ledger.service';

@Injectable()
export class PaymentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stripeConnectService: StripeConnectService,
    private readonly payHereService: PayHereService,
    private readonly walletLedgerService: WalletLedgerService,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  async getPassengerTransactions(passengerId: string) {
    const txs = await this.prisma.transaction.findMany({
      where: { passengerId },
      orderBy: { createdAt: 'desc' },
    });

    return txs.map((tx) => ({
      ...tx,
      _id: tx.id,
      amount: Number(tx.amount),
    }));
  }

  async getDriverDailySummary(driverId: string) {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);

    const [completedAgg, activeTrips] = await Promise.all([
      this.prisma.journey.aggregate({
        where: {
          driverId,
          status: 'COMPLETED',
          startTimestamp: { gte: todayStart, lte: todayEnd },
        },
        _sum: { fareCalculated: true },
        _count: { _all: true },
      }),
      this.prisma.journey.count({
        where: {
          driverId,
          status: 'IN_PROGRESS',
        },
      }),
    ]);

    const totalTrips = completedAgg._count._all;
    const totalEarnings = Number(completedAgg._sum.fareCalculated ?? 0);
    const averageFare =
      totalTrips > 0 ? Math.round((totalEarnings / totalTrips) * 100) / 100 : 0;

    return {
      date: todayStart.toISOString().slice(0, 10),
      totalEarnings: Math.round(totalEarnings * 100) / 100,
      totalTrips,
      activeTrips,
      averageFare,
    };
  }

  async createPaymentIntent(
    amount: number,
    currency = 'lkr',
    metadata: Record<string, any> = {},
    passengerId: string,
  ) {
    const normalizedCurrency = (currency || 'lkr').toLowerCase().trim();
    if (normalizedCurrency === 'lkr' && amount < 500) {
      throw new BadRequestException('Minimum top-up amount is LKR 500');
    }

    return await this.stripeConnectService.createPaymentIntent(
      amount,
      passengerId,
      normalizedCurrency,
      metadata,
    );
  }

  async createCompanyOnboardingLink(companyId: string) {
    const company = await this.prisma.busCompany.findUnique({
      where: { id: companyId },
    });
    if (!company) {
      throw new NotFoundException('Company not found');
    }

    const corsOrigins = this.configService?.get<string>('CORS_ORIGINS') || '';
    const frontendOrigin =
      this.configService?.get<string>('FRONTEND_URL')?.trim() ||
      corsOrigins.split(',')[0]?.trim();

    if (!frontendOrigin) {
      throw new ServiceUnavailableException(
        'FRONTEND_URL or CORS_ORIGINS must be configured for onboarding redirect URLs',
      );
    }

    let accountId = company.stripeConnectAccountId;
    if (!accountId || accountId.startsWith('acct_123fake')) {
      accountId = await this.stripeConnectService.createExpressAccount(
        company.email,
        company.companyName,
        company.id,
      );
      await this.prisma.busCompany.update({
        where: { id: company.id },
        data: { stripeConnectAccountId: accountId },
      });
    }

    const cleanOrigin = frontendOrigin.replace(/\/+$/, '');
    const onboardingUrl = await this.stripeConnectService.createAccountLink(
      accountId,
      `${cleanOrigin}/company/dashboard/stripe?onboarding=refresh`,
      `${cleanOrigin}/company/dashboard/stripe?onboarding=complete`,
    );

    return { accountId, url: onboardingUrl };
  }

  async initPayHereCheckout(
    passengerId: string,
    amount: number,
    currency = 'LKR',
    platform: 'WEB' | 'APP' = 'WEB',
  ) {
    const normalizedCurrency = (currency || 'LKR').toUpperCase().trim();
    if (normalizedCurrency !== 'LKR') {
      throw new BadRequestException(
        'PayHere top-up currently supports LKR only',
      );
    }
    if (!Number.isFinite(amount) || amount < 100) {
      throw new BadRequestException('Minimum PayHere top-up amount is LKR 100');
    }

    const orderId = this.payHereService.generateOrderId();
    const { passenger } =
      await this.walletLedgerService.createPendingPayHereTopUp(
        passengerId,
        amount,
        orderId,
      );

    return this.payHereService.buildCheckoutPayload({
      orderId,
      amount,
      currency: normalizedCurrency,
      platform,
      passenger,
    });
  }

  async handlePayHereWebhook(payload: PayHereWebhookPayload) {
    this.payHereService.verifyWebhookSignature(payload);

    return this.walletLedgerService.processPayHereWebhookResult({
      orderId: String(payload.order_id),
      payherePaymentId: payload.payment_id
        ? String(payload.payment_id)
        : undefined,
      paidAmount: Number(payload.payhere_amount),
      paidCurrency: String(payload.payhere_currency),
      statusCode: String(payload.status_code),
    });
  }
}
