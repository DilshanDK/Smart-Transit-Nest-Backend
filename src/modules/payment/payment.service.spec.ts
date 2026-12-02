import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentService } from './payment.service';
import { PrismaService } from '../../core/database/prisma.service';
import { StripeConnectService } from './services/stripe-connect.service';
import { PayHereService } from './services/payhere.service';
import { WalletLedgerService } from './services/wallet-ledger.service';

describe('PaymentService', () => {
  let service: PaymentService;

  const mockPrismaService = {
    transaction: {
      findMany: jest.fn(),
    },
    journey: {
      aggregate: jest.fn(),
      count: jest.fn(),
    },
  };

  const mockStripeConnectService = {
    createPaymentIntent: jest.fn(),
  };

  const mockPayHereService = {
    generateOrderId: jest.fn().mockReturnValue('STPH-TEST01'),
    buildCheckoutPayload: jest.fn(),
    verifyWebhookSignature: jest.fn(),
  };

  const mockWalletLedgerService = {
    createPendingPayHereTopUp: jest.fn(),
    processPayHereWebhookResult: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: StripeConnectService, useValue: mockStripeConnectService },
        { provide: PayHereService, useValue: mockPayHereService },
        { provide: WalletLedgerService, useValue: mockWalletLedgerService },
        { provide: ConfigService, useValue: { get: jest.fn(() => 'http://localhost:4001') } },
      ],
    }).compile();

    service = module.get<PaymentService>(PaymentService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('returns formatted passenger transactions with numeric amount and _id alias', async () => {
    mockPrismaService.transaction.findMany.mockResolvedValue([
      {
        id: 'tx-uuid-1',
        type: 'WALLET_TOPUP',
        amount: '500.00',
        passengerId: 'pax-uuid-1',
      },
    ]);

    const result = await service.getPassengerTransactions('pax-uuid-1');
    expect(result).toEqual([
      {
        id: 'tx-uuid-1',
        _id: 'tx-uuid-1',
        type: 'WALLET_TOPUP',
        amount: 500,
        passengerId: 'pax-uuid-1',
      },
    ]);
  });

  it('rejects LKR top-up intents below LKR 500', async () => {
    await expect(
      service.createPaymentIntent(450, 'lkr', {}, 'pax-uuid-1'),
    ).rejects.toThrow(BadRequestException);
    expect(mockStripeConnectService.createPaymentIntent).not.toHaveBeenCalled();
  });

  it('forwards currency and metadata to StripeConnectService', async () => {
    mockStripeConnectService.createPaymentIntent.mockResolvedValue({
      clientSecret: 'cs_test_123',
      id: 'pi_123',
    });

    const result = await service.createPaymentIntent(
      1000,
      'lkr',
      { source: 'mobile' },
      'pax-uuid-1',
    );

    expect(result).toEqual({ clientSecret: 'cs_test_123', id: 'pi_123' });
    expect(mockStripeConnectService.createPaymentIntent).toHaveBeenCalledWith(
      1000,
      'pax-uuid-1',
      'lkr',
      { source: 'mobile' },
    );
  });

  it('summarizes driver daily completed earnings and active trips', async () => {
    mockPrismaService.journey.aggregate.mockResolvedValue({
      _sum: { fareCalculated: '425.50' },
      _count: { _all: 5 },
    });
    mockPrismaService.journey.count.mockResolvedValue(2);

    const summary = await service.getDriverDailySummary('drv-uuid-1');
    expect(summary.totalEarnings).toBe(425.5);
    expect(summary.totalTrips).toBe(5);
    expect(summary.activeTrips).toBe(2);
    expect(summary.averageFare).toBe(85.1);
  });
});
