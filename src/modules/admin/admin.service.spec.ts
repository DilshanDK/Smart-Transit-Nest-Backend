import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { AdminService } from './admin.service';
import { PrismaService } from '../../core/database/prisma.service';

describe('AdminService', () => {
  let service: AdminService;

  const mockTx = {
    payout: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    transaction: {
      create: jest.fn(),
    },
  };
  const mockPrisma = {
    $transaction: jest.fn((cb: (tx: typeof mockTx) => Promise<any>) => cb(mockTx)),
    payout: { findMany: jest.fn() },
    busCompany: { findUnique: jest.fn(), update: jest.fn() },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<AdminService>(AdminService);
  });

  it('marks PENDING payout SETTLED with bankReferenceId and writes ledger transaction', async () => {
    mockTx.payout.findUnique.mockResolvedValue({
      id: 'pay-1',
      companyId: 'co-1',
      status: 'PENDING',
      netPayoutAmount: '900.00',
      grossAmount: '1000.00',
      platformCommission: '100.00',
    });
    mockTx.payout.update.mockResolvedValue({
      id: 'pay-1',
      status: 'SETTLED',
      bankReferenceId: 'SLIPS-2026-001',
      grossAmount: '1000.00',
      platformCommission: '100.00',
      netPayoutAmount: '900.00',
    });

    const result = await service.settlePayout('pay-1', 'admin-1', 'SLIPS-2026-001');
    expect(result.payout.status).toBe('SETTLED');
    expect(mockTx.transaction.create).toHaveBeenCalledWith({
      data: {
        type: 'COMPANY_PAYOUT',
        status: 'SUCCEEDED',
        amount: '900.00',
        companyId: 'co-1',
      },
    });
  });

  it('rejects settling an already settled payout', async () => {
    mockTx.payout.findUnique.mockResolvedValue({
      id: 'pay-1',
      status: 'SETTLED',
    });

    await expect(
      service.settlePayout('pay-1', 'admin-1', 'SLIPS-DUP'),
    ).rejects.toThrow(BadRequestException);
  });

  it('exports SLIPS/CEFTS bulk CSV for pending bank transfers', async () => {
    mockPrisma.payout.findMany.mockResolvedValue([
      {
        id: 'pay-1',
        grossAmount: '1000.00',
        platformCommission: '100.00',
        netPayoutAmount: '900.00',
        company: {
          companyId: 'CO-1',
          companyName: 'City Transit',
          bankName: 'Commercial Bank',
          branchName: 'Kandy',
          accountHolderName: 'City Transit Pvt Ltd',
          accountNumber: '1234567890',
        },
      },
    ]);

    const csv = await service.exportPendingSlipsCsv();
    expect(csv).toContain('Net SLIPS Transfer (LKR)');
    expect(csv).toContain('Commercial Bank');
    expect(csv).toContain('900.00');
  });
});
