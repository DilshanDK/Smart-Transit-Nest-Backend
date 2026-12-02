import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../../core/database/prisma.service';
import { StripeConnectService } from '../../payment/services/stripe-connect.service';

export const PLATFORM_COMMISSION_RATE = 0.1;

@Injectable()
export class PayoutCronService implements OnModuleInit {
  private readonly logger = new Logger(PayoutCronService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripeConnectService: StripeConnectService,
  ) {}

  onModuleInit() {
    this.logger.log(
      'PayoutCronService initialized. Nightly hybrid payout scheduled for midnight.',
    );
  }

  calculateSplit(grossAmount: number) {
    const gross = Number(grossAmount.toFixed(2));
    const commission = Number((gross * PLATFORM_COMMISSION_RATE).toFixed(2));
    const net = Number((gross - commission).toFixed(2));
    return { gross, commission, net };
  }

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async handleNightlyPayout(): Promise<{
    processed: number;
    stripeSettled: number;
    bankQueued: number;
  }> {
    this.logger.log('Starting nightly hybrid payout process for bus companies...');
    let processed = 0;
    let stripeSettled = 0;
    let bankQueued = 0;

    try {
      const companies = await this.prisma.busCompany.findMany({
        where: {
          pendingLedgerBalance: { gt: 0 },
        },
      });

      this.logger.log(
        `Found ${companies.length} bus companies with positive pending ledger balance.`,
      );

      for (const company of companies) {
        const balance = Number(company.pendingLedgerBalance ?? 0);
        if (balance <= 0) continue;

        const { gross, commission, net } = this.calculateSplit(balance);
        const grossStr = gross.toFixed(2);
        const commissionStr = commission.toFixed(2);
        const netStr = net.toFixed(2);
        const todayStr = new Date().toISOString().slice(0, 10);

        const canUseStripe = Boolean(
          company.isOnboarded &&
            company.stripeConnectAccountId &&
            !company.stripeConnectAccountId.startsWith('acct_123fake'),
        );

        if (canUseStripe && company.stripeConnectAccountId) {
          const idempotencyKey = `payout_${company.id}_${todayStr}_${Date.now()}`;
          try {
            const transfer = await this.stripeConnectService.createTransfer(
              net,
              company.stripeConnectAccountId,
              `Daily net payout (90%) for ${company.companyName} - Date: ${todayStr}`,
              { idempotencyKey },
            );

            await this.prisma.$transaction(async (tx) => {
              await tx.busCompany.update({
                where: { id: company.id },
                data: { pendingLedgerBalance: { decrement: grossStr } },
              });

              await tx.payout.create({
                data: {
                  companyId: company.id,
                  method: 'STRIPE_CONNECT',
                  status: 'SETTLED',
                  grossAmount: grossStr,
                  platformCommission: commissionStr,
                  netPayoutAmount: netStr,
                  stripeTransferId: transfer.id,
                  settledAt: new Date(),
                },
              });

              await tx.transaction.create({
                data: {
                  type: 'COMPANY_PAYOUT',
                  paymentProvider: 'STRIPE',
                  status: 'SUCCEEDED',
                  amount: netStr,
                  companyId: company.id,
                  stripeTransferId: transfer.id,
                },
              });
            });

            processed++;
            stripeSettled++;
            this.logger.log(
              `Stripe payout settled for ${company.companyName}: Gross LKR ${grossStr}, Fee LKR ${commissionStr}, Net LKR ${netStr}`,
            );
            continue;
          } catch (error: any) {
            this.logger.warn(
              `Stripe payout failed for ${company.companyName}; falling back to BANK_TRANSFER queue: ${error.message}`,
            );
          }
        }

        try {
          await this.prisma.$transaction(async (tx) => {
            await tx.busCompany.update({
              where: { id: company.id },
              data: { pendingLedgerBalance: { decrement: grossStr } },
            });

            await tx.payout.create({
              data: {
                companyId: company.id,
                method: 'BANK_TRANSFER',
                status: 'PENDING',
                grossAmount: grossStr,
                platformCommission: commissionStr,
                netPayoutAmount: netStr,
              },
            });
          });

          processed++;
          bankQueued++;
          this.logger.log(
            `Queued PENDING bank transfer for ${company.companyName}: Gross LKR ${grossStr}, Fee LKR ${commissionStr}, Net LKR ${netStr}`,
          );
        } catch (error: any) {
          this.logger.error(
            `Failed to queue payout for ${company.companyName}: ${error.message}`,
            error.stack,
          );
        }
      }

      this.logger.log(
        `Nightly hybrid payout finished: processed=${processed}, stripeSettled=${stripeSettled}, bankQueued=${bankQueued}`,
      );
      return { processed, stripeSettled, bankQueued };
    } catch (error: any) {
      this.logger.error(
        `Nightly payout cron job failed: ${error.message}`,
        error.stack,
      );
      throw error;
    }
  }
}
