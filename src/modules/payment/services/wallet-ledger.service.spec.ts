import { Test, TestingModule } from '@nestjs/testing';
import { HttpStatus, NotFoundException } from '@nestjs/common';
import { WalletLedgerService } from './wallet-ledger.service';
import { PrismaService } from '../../../core/database/prisma.service';
import { NotificationsGateway } from '../../notifications/notifications.gateway';

describe('WalletLedgerService', () => {
  let service: WalletLedgerService;

  const mockNotificationsGateway = {
    emitToUser: jest.fn(),
  };

  const mockTx = {
    $queryRaw: jest.fn(),
    passenger: {
      update: jest.fn(),
    },
    busCompany: {
      update: jest.fn(),
    },
    transaction: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
  };

  const mockPrismaService = {
    $transaction: jest.fn((cb: (tx: typeof mockTx) => Promise<any>) =>
      cb(mockTx),
    ),
    transaction: {
      findMany: jest.fn(),
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WalletLedgerService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: NotificationsGateway, useValue: mockNotificationsGateway },
      ],
    }).compile();

    service = module.get<WalletLedgerService>(WalletLedgerService);
  });

  it('deducts fare atomically and credits company ledger', async () => {
    mockTx.$queryRaw.mockResolvedValue([
      { id: 'pax-1', wallet_balance: '200.00' },
    ]);
    mockTx.passenger.update.mockResolvedValue({
      id: 'pax-1',
      walletBalance: '120.00',
    });
    mockTx.busCompany.update.mockResolvedValue({
      id: 'co-1',
      pendingLedgerBalance: '80.00',
    });
    mockTx.transaction.create.mockResolvedValue({
      id: 'tx-1',
      type: 'JOURNEY_DEDUCTION',
      amount: '80.00',
    });

    const result = await service.deductFare('pax-1', 80, 'co-1', 'journey-1');

    expect(result.remainingBalance).toBe(120);
    expect(result.transaction._id).toBe('tx-1');
    expect(result.transaction.amount).toBe(80);
    expect(mockTx.passenger.update).toHaveBeenCalledTimes(1);
    expect(mockTx.busCompany.update).toHaveBeenCalledTimes(1);
  });

  it('throws 402 Payment Required when wallet balance is insufficient', async () => {
    mockTx.$queryRaw.mockResolvedValue([
      { id: 'pax-1', wallet_balance: '30.00' },
    ]);

    await expect(
      service.deductFare('pax-1', 80, 'co-1', 'journey-1'),
    ).rejects.toMatchObject({
      status: HttpStatus.PAYMENT_REQUIRED,
    });
    expect(mockTx.passenger.update).not.toHaveBeenCalled();
  });

  it('skips duplicate Stripe webhook top-up idempotently', async () => {
    mockTx.transaction.findUnique.mockResolvedValue({ id: 'existing-tx' });

    await service.creditFromTopUp('pax-1', 500, 'pi_duplicate');

    expect(mockTx.passenger.update).not.toHaveBeenCalled();
    expect(mockNotificationsGateway.emitToUser).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when crediting unknown passenger', async () => {
    mockTx.transaction.findUnique.mockResolvedValue(null);
    mockTx.$queryRaw.mockResolvedValue([]);

    await expect(
      service.creditFromTopUp('missing-pax', 500, 'pi_new'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('credits wallet and emits wallet_updated socket event on new top-up', async () => {
    mockTx.transaction.findUnique.mockResolvedValue(null);
    mockTx.$queryRaw.mockResolvedValue([{ id: 'pax-1' }]);
    mockTx.passenger.update.mockResolvedValue({
      id: 'pax-1',
      walletBalance: '1500.00',
    });
    mockTx.transaction.create.mockResolvedValue({ id: 'tx-2' });

    await service.creditFromTopUp('pax-1', 500, 'pi_valid_123');

    expect(mockTx.transaction.create).toHaveBeenCalledTimes(1);
    expect(mockNotificationsGateway.emitToUser).toHaveBeenCalledWith(
      'pax-1',
      'wallet_updated',
      { balance: 1500 },
    );
  });

  it('settles PayHere webhook status_code=2 atomically and emits wallet_updated', async () => {
    mockTx.transaction.findUnique.mockResolvedValue({
      id: 'tx-ph-1',
      orderId: 'STPH-100',
      passengerId: 'pax-1',
      amount: '1000.00',
      status: 'PENDING',
    });
    mockTx.$queryRaw.mockResolvedValue([{ id: 'pax-1' }]);
    mockTx.passenger.update.mockResolvedValue({
      id: 'pax-1',
      walletBalance: '2500.00',
    });
    mockTx.transaction.update.mockResolvedValue({ id: 'tx-ph-1' });

    const outcome = await service.processPayHereWebhookResult({
      orderId: 'STPH-100',
      payherePaymentId: '32001234',
      paidAmount: 1000,
      paidCurrency: 'LKR',
      statusCode: '2',
    });

    expect(outcome).toEqual({ settled: true });
    expect(mockTx.transaction.update).toHaveBeenCalledWith({
      where: { id: 'tx-ph-1' },
      data: { status: 'SUCCEEDED', payherePaymentId: '32001234' },
    });
    expect(mockNotificationsGateway.emitToUser).toHaveBeenCalledWith(
      'pax-1',
      'wallet_updated',
      { balance: 2500 },
    );
  });

  it('skips already settled PayHere webhook idempotently', async () => {
    mockTx.transaction.findUnique.mockResolvedValue({
      id: 'tx-ph-1',
      orderId: 'STPH-100',
      status: 'SUCCEEDED',
    });

    const outcome = await service.processPayHereWebhookResult({
      orderId: 'STPH-100',
      paidAmount: 1000,
      paidCurrency: 'LKR',
      statusCode: '2',
    });

    expect(outcome).toEqual({ settled: false, reason: 'already_settled' });
    expect(mockTx.passenger.update).not.toHaveBeenCalled();
  });

  it('marks PayHere transaction FAILED when status_code is not 2', async () => {
    mockTx.transaction.findUnique.mockResolvedValue({
      id: 'tx-ph-1',
      orderId: 'STPH-100',
      status: 'PENDING',
    });

    const outcome = await service.processPayHereWebhookResult({
      orderId: 'STPH-100',
      payherePaymentId: '32009999',
      paidAmount: 1000,
      paidCurrency: 'LKR',
      statusCode: '-2',
    });

    expect(outcome).toEqual({ settled: false, reason: 'status_code_-2' });
    expect(mockTx.transaction.update).toHaveBeenCalledWith({
      where: { id: 'tx-ph-1' },
      data: { status: 'FAILED', payherePaymentId: '32009999' },
    });
    expect(mockTx.passenger.update).not.toHaveBeenCalled();
  });
});
