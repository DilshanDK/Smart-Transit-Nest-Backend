import {
  Injectable,
  Logger,
  InternalServerErrorException,
  NotFoundException,
  BadRequestException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../core/database/prisma.service';
import { NotificationsGateway } from '../../notifications/notifications.gateway';

@Injectable()
export class WalletLedgerService {
  private readonly logger = new Logger(WalletLedgerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsGateway: NotificationsGateway,
  ) {}

  /**
   * Deducts fare from passenger wallet and credits it to the bus company
   * using row-level locking inside a PostgreSQL transaction.
   */
  async deductFare(
    passengerId: string,
    amount: number,
    companyId: string | null | undefined,
    journeyId: string,
    txClient?: Prisma.TransactionClient,
  ): Promise<{ transaction: any; remainingBalance: number }> {
    const runDeduction = async (tx: Prisma.TransactionClient) => {
      const lockedPassengers = await tx.$queryRaw<
        Array<{ id: string; wallet_balance: unknown }>
      >`
        SELECT id, wallet_balance
        FROM passengers
        WHERE id = ${passengerId}::uuid
        FOR UPDATE
      `;

      if (!lockedPassengers.length) {
        throw new NotFoundException(`Passenger ${passengerId} not found`);
      }

      const currentBalance = Number(lockedPassengers[0].wallet_balance ?? 0);
      if (currentBalance < amount) {
        throw new HttpException(
          'Insufficient wallet balance',
          HttpStatus.PAYMENT_REQUIRED,
        );
      }

      const remainingBalance = Number((currentBalance - amount).toFixed(2));
      const fareStr = amount.toFixed(2);

      await tx.passenger.update({
        where: { id: passengerId },
        data: { walletBalance: { decrement: fareStr } },
      });

      if (companyId) {
        await tx.busCompany.update({
          where: { id: companyId },
          data: { pendingLedgerBalance: { increment: fareStr } },
        });
      }

      const transaction = await tx.transaction.create({
        data: {
          type: 'JOURNEY_DEDUCTION',
          status: 'SUCCEEDED',
          amount: fareStr,
          passengerId,
          companyId: companyId || null,
          journeyId,
        },
      });

      return {
        transaction: {
          ...transaction,
          _id: transaction.id,
          amount: Number(transaction.amount),
        },
        remainingBalance,
      };
    };

      if (txClient) {
      return runDeduction(txClient);
    }

    const result = await this.prisma.$transaction((tx) => runDeduction(tx), {
      isolationLevel: 'ReadCommitted',
    });
    this.emitWalletUpdated(passengerId, result.remainingBalance);
    return result;
  }

  emitWalletUpdated(passengerId: string, balance: number): void {
    this.notificationsGateway.emitToUser(passengerId, 'wallet_updated', {
      balance,
    });
  }

  /**
   * Credits a passenger's wallet (e.g., from a Stripe webhook) atomically & idempotently.
   */
  async creditFromTopUp(
    passengerId: string,
    amount: number,
    stripePaymentIntentId: string,
  ): Promise<void> {
    const maxRetries = 3;
    let attempt = 0;

    while (attempt < maxRetries) {
      attempt++;
      try {
        const result = await this.prisma.$transaction(
          async (tx) => {
            const existingTx = await tx.transaction.findUnique({
              where: { stripePaymentIntentId },
            });

            if (existingTx) {
              this.logger.warn(
                `Payment Intent ${stripePaymentIntentId} already processed. Skipping.`,
              );
              return null;
            }

            const lockedPassengers = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT id
              FROM passengers
              WHERE id = ${passengerId}::uuid
              FOR UPDATE
            `;

            if (!lockedPassengers.length) {
              throw new NotFoundException(`Passenger ${passengerId} not found`);
            }

            const creditStr = amount.toFixed(2);

            const passenger = await tx.passenger.update({
              where: { id: passengerId },
              data: { walletBalance: { increment: creditStr } },
            });

            await tx.transaction.create({
              data: {
                type: 'WALLET_TOPUP',
                paymentProvider: stripePaymentIntentId.startsWith('sandbox_')
                  ? 'SANDBOX'
                  : 'STRIPE',
                status: 'SUCCEEDED',
                amount: creditStr,
                passengerId,
                stripePaymentIntentId,
              },
            });

            return Number(passenger.walletBalance);
          },
          { isolationLevel: 'Serializable' },
        );

        if (result !== null) {
          this.logger.log(
            `Credited LKR ${amount} to passenger ${passengerId} (Attempt ${attempt})`,
          );

          this.notificationsGateway.emitToUser(passengerId, 'wallet_updated', {
            balance: result,
          });
        }
        return;
      } catch (error: any) {
        if (error instanceof NotFoundException) {
          throw error;
        }

        const isSerializationConflict = error?.code === 'P2034';
        if (isSerializationConflict && attempt < maxRetries) {
          this.logger.warn(
            `Serialization conflict during wallet credit (attempt ${attempt}/${maxRetries}). Retrying in 100ms...`,
          );
          await new Promise((resolve) => setTimeout(resolve, 100));
        } else {
          this.logger.error(
            `Failed to credit wallet from top up (Attempt ${attempt}/${maxRetries})`,
            error,
          );
          throw new InternalServerErrorException('Wallet credit failed');
        }
      }
    }
  }

  async createPendingPayHereTopUp(
    passengerId: string,
    amount: number,
    orderId: string,
  ) {
    const passenger = await this.prisma.passenger.findUnique({
      where: { id: passengerId },
      select: { id: true, fullName: true, email: true },
    });
    if (!passenger) {
      throw new NotFoundException(`Passenger ${passengerId} not found`);
    }

    const transaction = await this.prisma.transaction.create({
      data: {
        type: 'WALLET_TOPUP',
        paymentProvider: 'PAYHERE',
        status: 'PENDING',
        amount: amount.toFixed(2),
        passengerId,
        orderId,
      },
    });

    return { passenger, transaction };
  }

  async processPayHereWebhookResult(params: {
    orderId: string;
    payherePaymentId?: string;
    paidAmount: number;
    paidCurrency: string;
    statusCode: string;
  }): Promise<{ settled: boolean; reason?: string }> {
    const { orderId, payherePaymentId, paidAmount, paidCurrency, statusCode } =
      params;

    const maxRetries = 3;
    let attempt = 0;

    while (attempt < maxRetries) {
      attempt++;
      try {
        const outcome = await this.prisma.$transaction(
          async (tx) => {
            const existingTx = await tx.transaction.findUnique({
              where: { orderId },
            });

            if (!existingTx) {
              throw new NotFoundException(
                `PayHere transaction order ${orderId} not found`,
              );
            }

            if (existingTx.status === 'SUCCEEDED') {
              this.logger.warn(
                `PayHere order ${orderId} already settled. Skipping duplicate webhook.`,
              );
              return { settled: false, reason: 'already_settled' } as const;
            }

            if (statusCode !== '2') {
              await tx.transaction.update({
                where: { id: existingTx.id },
                data: {
                  status: 'FAILED',
                  payherePaymentId:
                    payherePaymentId ?? existingTx.payherePaymentId,
                },
              });
              return {
                settled: false,
                reason: `status_code_${statusCode}`,
              } as const;
            }

            const expectedAmount = Number(existingTx.amount);
            if (
              paidCurrency.toUpperCase() !== 'LKR' ||
              !Number.isFinite(paidAmount) ||
              paidAmount < expectedAmount
            ) {
              throw new BadRequestException(
                `PayHere amount/currency mismatch for order ${orderId}`,
              );
            }

            if (!existingTx.passengerId) {
              throw new BadRequestException(
                `PayHere order ${orderId} has no passengerId`,
              );
            }

            const lockedPassengers = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT id
              FROM passengers
              WHERE id = ${existingTx.passengerId}::uuid
              FOR UPDATE
            `;
            if (!lockedPassengers.length) {
              throw new NotFoundException(
                `Passenger ${existingTx.passengerId} not found`,
              );
            }

            const creditStr = expectedAmount.toFixed(2);
            const passenger = await tx.passenger.update({
              where: { id: existingTx.passengerId },
              data: { walletBalance: { increment: creditStr } },
            });

            await tx.transaction.update({
              where: { id: existingTx.id },
              data: {
                status: 'SUCCEEDED',
                payherePaymentId:
                  payherePaymentId ?? existingTx.payherePaymentId,
              },
            });

            return {
              settled: true,
              passengerId: existingTx.passengerId,
              balance: Number(passenger.walletBalance),
              creditedAmount: expectedAmount,
            } as const;
          },
          { isolationLevel: 'Serializable' },
        );

        if (outcome.settled) {
          this.logger.log(
            `Credited LKR ${outcome.creditedAmount} via PayHere order ${orderId} to passenger ${outcome.passengerId}`,
          );
          this.notificationsGateway.emitToUser(
            outcome.passengerId,
            'wallet_updated',
            { balance: outcome.balance },
          );
          return { settled: true };
        }

        return { settled: false, reason: outcome.reason };
      } catch (error: any) {
        if (
          error instanceof NotFoundException ||
          error instanceof BadRequestException
        ) {
          throw error;
        }

        const isSerializationConflict = error?.code === 'P2034';
        if (isSerializationConflict && attempt < maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        } else {
          this.logger.error(
            `Failed to process PayHere webhook for order ${orderId} (Attempt ${attempt}/${maxRetries})`,
            error,
          );
          throw new InternalServerErrorException(
            'PayHere ledger settlement failed',
          );
        }
      }
    }

    return { settled: false, reason: 'max_retries_exceeded' };
  }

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

  async syncStripeConnectAccount(
    accountId: string,
    isOnboarded: boolean,
  ): Promise<void> {
    await this.prisma.busCompany.updateMany({
      where: { stripeConnectAccountId: accountId },
      data: { isOnboarded },
    });
  }

  async handleStripeChargeRefund(
    stripePaymentIntentId: string,
    refundedAmount: number,
  ): Promise<void> {
    if (!stripePaymentIntentId) return;

    await this.prisma.$transaction(async (tx) => {
      const original = await tx.transaction.findUnique({
        where: { stripePaymentIntentId },
      });
      if (!original || !original.passengerId || original.status === 'FAILED') {
        return;
      }

      const refundAmount = Math.min(refundedAmount, Number(original.amount));
      if (refundAmount <= 0) return;

      await tx.transaction.update({
        where: { id: original.id },
        data: { status: 'FAILED' },
      });

      const updatedPassenger = await tx.passenger.update({
        where: { id: original.passengerId },
        data: { walletBalance: { decrement: refundAmount.toFixed(2) } },
      });

      this.emitWalletUpdated(
        original.passengerId,
        Number(updatedPassenger.walletBalance),
      );
    });
  }
}
