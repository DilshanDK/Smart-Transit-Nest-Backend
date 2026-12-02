import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../core/database/prisma.service';

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  async getOverview() {
    const [
      companiesCount,
      driversCount,
      passengersCount,
      completedJourneysAgg,
      commissionAgg,
      pendingBankAgg,
      flaggedJourneysCount,
    ] = await Promise.all([
      this.prisma.busCompany.count(),
      this.prisma.driver.count(),
      this.prisma.passenger.count(),
      this.prisma.journey.aggregate({
        where: { status: 'COMPLETED' },
        _sum: { fareCalculated: true },
        _count: { _all: true },
      }),
      this.prisma.payout.aggregate({
        _sum: { platformCommission: true },
      }),
      this.prisma.payout.aggregate({
        where: { method: 'BANK_TRANSFER', status: 'PENDING' },
        _sum: { netPayoutAmount: true },
        _count: { _all: true },
      }),
      this.prisma.journey.count({
        where: { status: { in: ['FAILED', 'IN_PROGRESS'] } },
      }),
    ]);

    return {
      totalCompanies: companiesCount,
      totalDrivers: driversCount,
      totalPassengers: passengersCount,
      completedTrips: completedJourneysAgg._count._all,
      totalGrossVolume: Number(completedJourneysAgg._sum.fareCalculated ?? 0),
      totalPlatformCommission: Number(
        commissionAgg._sum.platformCommission ?? 0,
      ),
      pendingBankPayoutsCount: pendingBankAgg._count._all,
      pendingBankPayoutsAmount: Number(
        pendingBankAgg._sum.netPayoutAmount ?? 0,
      ),
      flaggedJourneysCount,
    };
  }

  async getPayouts(status?: 'PENDING' | 'SETTLED') {
    const payouts = await this.prisma.payout.findMany({
      where: status ? { status } : undefined,
      include: {
        company: {
          select: {
            id: true,
            companyId: true,
            companyName: true,
            email: true,
            bankName: true,
            branchName: true,
            accountNumber: true,
            accountHolderName: true,
            isBankVerified: true,
            isOnboarded: true,
            stripeConnectAccountId: true,
          },
        },
        settledByAdmin: {
          select: {
            id: true,
            adminId: true,
            fullName: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return payouts.map((p) => ({
      ...p,
      _id: p.id,
      grossAmount: Number(p.grossAmount),
      platformCommission: Number(p.platformCommission),
      netPayoutAmount: Number(p.netPayoutAmount),
    }));
  }

  async settlePayout(payoutId: string, adminId: string, bankReferenceId: string) {
    const trimmedRef = bankReferenceId.trim();
    if (!trimmedRef) {
      throw new BadRequestException('bankReferenceId is required');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.payout.findUnique({ where: { id: payoutId } });
      if (!existing) {
        throw new NotFoundException('Payout record not found');
      }
      if (existing.status === 'SETTLED') {
        throw new BadRequestException('Payout is already marked as SETTLED');
      }

      const settled = await tx.payout.update({
        where: { id: payoutId },
        data: {
          status: 'SETTLED',
          bankReferenceId: trimmedRef,
          settledAt: new Date(),
          settledByAdminId: adminId,
        },
      });

      await tx.transaction.create({
        data: {
          type: 'COMPANY_PAYOUT',
          status: 'SUCCEEDED',
          amount: Number(existing.netPayoutAmount).toFixed(2),
          companyId: existing.companyId,
        },
      });

      return settled;
    });

    return {
      message: 'Bank settlement marked as SETTLED',
      payout: {
        ...updated,
        _id: updated.id,
        grossAmount: Number(updated.grossAmount),
        platformCommission: Number(updated.platformCommission),
        netPayoutAmount: Number(updated.netPayoutAmount),
      },
    };
  }

  async exportPendingSlipsCsv(): Promise<string> {
    const pendingBank = await this.prisma.payout.findMany({
      where: { method: 'BANK_TRANSFER', status: 'PENDING' },
      include: {
        company: {
          select: {
            companyId: true,
            companyName: true,
            bankName: true,
            branchName: true,
            accountHolderName: true,
            accountNumber: true,
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    const escapeCsv = (value: string) => `"${value.replace(/"/g, '""')}"`;
    const headers = [
      'Payout ID',
      'Company ID',
      'Company Name',
      'Bank Name',
      'Branch Name',
      'Account Holder',
      'Account Number',
      'Gross Amount (LKR)',
      'Platform Fee 10% (LKR)',
      'Net SLIPS Transfer (LKR)',
    ];

    const rows = pendingBank.map((p) =>
      [
        p.id,
        p.company.companyId,
        escapeCsv(p.company.companyName),
        escapeCsv(p.company.bankName || 'NOT_SET'),
        escapeCsv(p.company.branchName || 'NOT_SET'),
        escapeCsv(p.company.accountHolderName || 'NOT_SET'),
        escapeCsv(p.company.accountNumber || 'NOT_SET'),
        Number(p.grossAmount).toFixed(2),
        Number(p.platformCommission).toFixed(2),
        Number(p.netPayoutAmount).toFixed(2),
      ].join(','),
    );

    return [headers.join(','), ...rows].join('\n');
  }

  async getCompanies() {
    const companies = await this.prisma.busCompany.findMany({
      select: {
        id: true,
        companyId: true,
        companyName: true,
        email: true,
        pendingLedgerBalance: true,
        isOnboarded: true,
        stripeConnectAccountId: true,
        bankName: true,
        branchName: true,
        accountNumber: true,
        accountHolderName: true,
        isBankVerified: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    return companies.map((c) => ({
      ...c,
      _id: c.id,
      pendingLedgerBalance: Number(c.pendingLedgerBalance ?? 0),
    }));
  }

  async verifyCompanyBank(companyId: string, isBankVerified: boolean) {
    const company = await this.prisma.busCompany.findUnique({
      where: { id: companyId },
    });
    if (!company) {
      throw new NotFoundException('Company not found');
    }

    const updated = await this.prisma.busCompany.update({
      where: { id: companyId },
      data: { isBankVerified },
    });

    return {
      message: isBankVerified
        ? 'Company bank account verified'
        : 'Company bank verification revoked',
      companyId: updated.id,
      isBankVerified: updated.isBankVerified,
    };
  }

  async getAuditJourneys() {
    const journeys = await this.prisma.journey.findMany({
      where: {
        status: { in: ['FAILED', 'IN_PROGRESS'] },
      },
      include: {
        passenger: {
          select: { passengerId: true, fullName: true, email: true },
        },
        driver: {
          select: { driverId: true, fullName: true },
        },
      },
      orderBy: { startTimestamp: 'desc' },
      take: 50,
    });

    return journeys.map((j) => ({
      ...j,
      _id: j.id,
      fareCalculated:
        j.fareCalculated != null ? Number(j.fareCalculated) : null,
    }));
  }
}
