import { Test, TestingModule } from '@nestjs/testing';
import { PayoutCronService } from './payout.cron';
import { PrismaService } from '../../../core/database/prisma.service';
import { StripeConnectService } from '../../payment/services/stripe-connect.service';

describe('PayoutCronService (Hybrid 90/10)', () => {
  let service: PayoutCronService;

  const mockTx = {
    busCompany: { update: jest.fn() },
    payout: { create: jest.fn() },
    transaction: { create: jest.fn() },
  };
  const mockPrisma = {
    busCompany: { findMany: jest.fn() },
    $transaction: jest.fn((cb: (tx: typeof mockTx) => Promise<any>) => cb(mockTx)),
  };
  const mockStripe = {
    createTransfer: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PayoutCronService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: StripeConnectService, useValue: mockStripe },
      ],
    }).compile();

    service = module.get<PayoutCronService>(PayoutCronService);
  });

  it('queues PENDING BANK_TRANSFER with 90/10 split when company is not Stripe-onboarded', async () => {
    mockPrisma.busCompany.findMany.mockResolvedValue([
      {
        id: 'co-bank',
        companyName: 'Lanka Transit',
        pendingLedgerBalance: '1000.00',
        isOnboarded: false,
        stripeConnectAccountId: null,
      },
    ]);

    const res = await service.handleNightlyPayout();

    expect(res).toEqual({ processed: 1, stripeSettled: 0, bankQueued: 1 });
    expect(mockStripe.createTransfer).not.toHaveBeenCalled();
    expect(mockTx.payout.create).toHaveBeenCalledWith({
      data: {
        companyId: 'co-bank',
        method: 'BANK_TRANSFER',
        status: 'PENDING',
        grossAmount: '1000.00',
        platformCommission: '100.00',
        netPayoutAmount: '900.00',
      },
    });
  });

  it('transfers 90% net via Stripe Connect when company is live onboarded', async () => {
    mockPrisma.busCompany.findMany.mockResolvedValue([
      {
        id: 'co-stripe',
        companyName: 'Express Transit',
        pendingLedgerBalance: '2000.00',
        isOnboarded: true,
        stripeConnectAccountId: 'acct_live123',
      },
    ]);
    mockStripe.createTransfer.mockResolvedValue({ id: 'tr_live_999' });

    const res = await service.handleNightlyPayout();

    expect(res).toEqual({ processed: 1, stripeSettled: 1, bankQueued: 0 });
    expect(mockStripe.createTransfer).toHaveBeenCalledWith(
      1800,
      'acct_live123',
      expect.stringContaining('Daily net payout (90%)'),
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(mockTx.payout.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        method: 'STRIPE_CONNECT',
        status: 'SETTLED',
        grossAmount: '2000.00',
        platformCommission: '200.00',
        netPayoutAmount: '1800.00',
        stripeTransferId: 'tr_live_999',
      }),
    });
  });
});
