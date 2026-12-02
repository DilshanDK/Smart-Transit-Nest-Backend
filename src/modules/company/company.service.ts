import {
  Injectable,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../core/database/prisma.service';
import { generateShortId } from '../../core/utils/id-generator';

@Injectable()
export class CompanyService {
  constructor(private readonly prisma: PrismaService) {}

  async getStats(companyId: string) {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);

    const [company, companyDrivers] = await Promise.all([
      this.prisma.busCompany.findUnique({ where: { id: companyId } }),
      this.prisma.driver.findMany({ where: { companyId } }),
    ]);

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    const activeDriversCount = companyDrivers.filter((d) => d.isOnShift).length;
    const activeBusesCount = new Set(
      companyDrivers
        .filter((d) => d.isOnShift && d.currentBusRegistration)
        .map((d) => d.currentBusRegistration),
    ).size;

    const [totalJourneys, revenueAgg] = await Promise.all([
      this.prisma.journey.count({
        where: {
          driver: { companyId },
          startTimestamp: { gte: todayStart, lte: todayEnd },
        },
      }),
      this.prisma.journey.aggregate({
        where: {
          driver: { companyId },
          status: 'COMPLETED',
          startTimestamp: { gte: todayStart, lte: todayEnd },
        },
        _sum: { fareCalculated: true },
      }),
    ]);

    return {
      dailyRevenue: Number(revenueAgg._sum.fareCalculated ?? 0),
      activeDrivers: activeDriversCount,
      activeBuses: activeBusesCount,
      totalJourneys,
      pendingLedgerBalance: Number(company.pendingLedgerBalance ?? 0),
      isOnboarded: company.isOnboarded,
      stripeConnectAccountId: company.stripeConnectAccountId ?? null,
      bankName: company.bankName ?? null,
      branchName: company.branchName ?? null,
      accountNumber: company.accountNumber ?? null,
      accountHolderName: company.accountHolderName ?? null,
      isBankVerified: company.isBankVerified,
    };
  }

  async getDrivers(companyId: string) {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const [drivers, allTimeStats, todayStats] = await Promise.all([
      this.prisma.driver.findMany({
        where: { companyId },
        select: {
          id: true,
          driverId: true,
          email: true,
          fullName: true,
          licenseNumber: true,
          companyId: true,
          isOnShift: true,
          currentBusRegistration: true,
          assignedRouteId: true,
          googleId: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.journey.groupBy({
        by: ['driverId'],
        where: { driver: { companyId }, status: 'COMPLETED' },
        _count: { _all: true },
        _sum: { fareCalculated: true },
      }),
      this.prisma.journey.groupBy({
        by: ['driverId'],
        where: {
          driver: { companyId },
          status: 'COMPLETED',
          startTimestamp: { gte: todayStart },
        },
        _count: { _all: true },
        _sum: { fareCalculated: true },
      }),
    ]);

    const allTimeMap = new Map(
      allTimeStats.map((r) => [
        r.driverId,
        {
          totalTrips: r._count._all,
          totalRevenue: Math.round(Number(r._sum.fareCalculated ?? 0) * 100) / 100,
        },
      ]),
    );
    const todayMap = new Map(
      todayStats.map((r) => [
        r.driverId,
        {
          todayTrips: r._count._all,
          todayRevenue: Math.round(Number(r._sum.fareCalculated ?? 0) * 100) / 100,
        },
      ]),
    );

    return drivers.map((d) => {
      const totals = allTimeMap.get(d.id) ?? { totalTrips: 0, totalRevenue: 0 };
      const today = todayMap.get(d.id) ?? { todayTrips: 0, todayRevenue: 0 };
      return {
        ...d,
        _id: d.id,
        ...totals,
        ...today,
      };
    });
  }

  async createDriver(
    companyId: string,
    dto: {
      fullName: string;
      email: string;
      licenseNumber: string;
      password?: string;
    },
  ) {
    const email = dto.email.toLowerCase();
    const existing = await this.prisma.driver.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException('A driver with this email already exists');
    }

    const defaultPassword = dto.password || 'driver123';
    const passwordHash = await bcrypt.hash(defaultPassword, 12);

    const driver = await this.prisma.driver.create({
      data: {
        driverId: `DR-${generateShortId(6)}`,
        fullName: dto.fullName,
        email,
        licenseNumber: dto.licenseNumber,
        companyId,
        passwordHash,
        isOnShift: false,
      },
    });

    return {
      message: 'Driver registered successfully',
      driver: {
        id: driver.id,
        _id: driver.id,
        driverId: driver.driverId,
        fullName: driver.fullName,
        email: driver.email,
        licenseNumber: driver.licenseNumber,
      },
    };
  }

  async assignDriverRouteAndBus(
    companyId: string,
    driverId: string,
    dto: { assignedRouteId: string; currentBusRegistration: string },
  ) {
    const existing = await this.prisma.driver.findFirst({
      where: { id: driverId, companyId },
    });
    if (!existing) {
      throw new NotFoundException('Driver not found under this company');
    }

    const driver = await this.prisma.driver.update({
      where: { id: existing.id },
      data: {
        assignedRouteId: dto.assignedRouteId,
        currentBusRegistration: dto.currentBusRegistration,
      },
    });

    return {
      message: 'Driver route and bus assigned successfully',
      driver: {
        id: driver.id,
        _id: driver.id,
        fullName: driver.fullName,
        assignedRouteId: driver.assignedRouteId,
        currentBusRegistration: driver.currentBusRegistration,
      },
    };
  }

  async getFleet(companyId: string) {
    const activeDrivers = await this.prisma.driver.findMany({
      where: { companyId, isOnShift: true },
    });

    return activeDrivers.map((d) => ({
      busRegistration: d.currentBusRegistration,
      driverName: d.fullName,
      driverId: d.id,
      assignedRouteId: d.assignedRouteId || '593',
      lastActive: d.updatedAt || new Date(),
    }));
  }

  async getRevenueByRoute(companyId: string) {
    const grouped = await this.prisma.journey.groupBy({
      by: ['routeId'],
      where: {
        driver: { companyId },
        status: 'COMPLETED',
      },
      _sum: { fareCalculated: true },
      _count: { _all: true },
    });

    return grouped.map((row) => ({
      routeId: row.routeId || 'Unknown',
      revenue: Number(row._sum.fareCalculated ?? 0),
      trips: row._count._all,
    }));
  }

  async exportJourneysToCsv(
    companyId: string,
    from?: string,
    to?: string,
  ): Promise<string> {
    const where: any = {
      driver: { companyId },
      status: 'COMPLETED',
    };

    if (from || to) {
      where.startTimestamp = {};
      if (from) {
        where.startTimestamp.gte = new Date(from);
      }
      if (to) {
        where.startTimestamp.lte = new Date(to);
      }
    }

    const journeys = await this.prisma.journey.findMany({
      where,
      include: { driver: { select: { fullName: true } } },
      orderBy: { startTimestamp: 'desc' },
    });

    const headers = [
      'Journey ID',
      'Driver Name',
      'Route ID',
      'Start Coordinates',
      'End Coordinates',
      'Start Time',
      'End Time',
      'Distance (Km)',
      'Fare (LKR)',
    ];

    const rows = journeys.map((j) => {
      const driverName = j.driver?.fullName || 'Unknown';
      const startCoords = `${j.startLng}; ${j.startLat}`;
      const endCoords =
        j.endLng != null && j.endLat != null
          ? `${j.endLng}; ${j.endLat}`
          : 'N/A';

      return [
        j.id,
        `"${driverName.replace(/"/g, '""')}"`,
        j.routeId || 'N/A',
        `"${startCoords}"`,
        `"${endCoords}"`,
        j.startTimestamp ? j.startTimestamp.toISOString() : 'N/A',
        j.endTimestamp ? j.endTimestamp.toISOString() : 'N/A',
        j.distanceKm !== null && j.distanceKm !== undefined
          ? j.distanceKm.toString()
          : 'N/A',
        j.fareCalculated != null ? Number(j.fareCalculated).toString() : '0',
      ];
    });

    return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
  }

  async getDailyRevenueTrend(companyId: string, from?: string, to?: string) {
    const endDate = to ? new Date(to) : new Date();
    endDate.setHours(23, 59, 59, 999);

    const startDate = from ? new Date(from) : new Date();
    if (!from) {
      startDate.setDate(startDate.getDate() - 6);
    }
    startDate.setHours(0, 0, 0, 0);

    const rows = await this.prisma.$queryRaw<
      Array<{ day_key: string; revenue: any }>
    >`
      SELECT
        TO_CHAR(j.start_timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day_key,
        COALESCE(SUM(j.fare_calculated), 0) AS revenue
      FROM journeys j
      INNER JOIN drivers d ON d.id = j.driver_id
      WHERE d.company_id = ${companyId}::uuid
        AND j.status = 'COMPLETED'
        AND j.start_timestamp >= ${startDate}
        AND j.start_timestamp <= ${endDate}
      GROUP BY day_key
      ORDER BY day_key ASC
    `;

    const dayMap = new Map<string, number>();
    const curr = new Date(startDate);
    let count = 0;
    while (curr <= endDate && count < 31) {
      const key = curr.toISOString().slice(0, 10);
      dayMap.set(key, 0);
      curr.setDate(curr.getDate() + 1);
      count++;
    }

    for (const row of rows) {
      if (dayMap.has(row.day_key)) {
        dayMap.set(row.day_key, Number(row.revenue ?? 0));
      }
    }

    const monthNames = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ];

    return Array.from(dayMap.entries()).map(([dateStr, revenue]) => {
      const d = new Date(dateStr);
      const label = `${monthNames[d.getMonth()]} ${d.getDate()}`;
      return {
        date: dateStr,
        day: label,
        revenue: Math.round(revenue * 100) / 100,
      };
    });
  }

  async getPeakHours(companyId: string, from?: string, to?: string) {
    const endDate = to ? new Date(to) : new Date();
    endDate.setHours(23, 59, 59, 999);

    const startDate = from ? new Date(from) : new Date();
    if (!from) {
      startDate.setDate(startDate.getDate() - 29);
    }
    startDate.setHours(0, 0, 0, 0);

    const rows = await this.prisma.$queryRaw<
      Array<{ hour_num: number; trips: bigint | number; revenue: unknown }>
    >`
      SELECT
        EXTRACT(HOUR FROM j.start_timestamp AT TIME ZONE 'Asia/Colombo')::int AS hour_num,
        COUNT(*)::bigint AS trips,
        COALESCE(SUM(j.fare_calculated), 0) AS revenue
      FROM journeys j
      INNER JOIN drivers d ON d.id = j.driver_id
      WHERE d.company_id = ${companyId}::uuid
        AND j.status = 'COMPLETED'
        AND j.start_timestamp >= ${startDate}
        AND j.start_timestamp <= ${endDate}
      GROUP BY hour_num
      ORDER BY hour_num ASC
    `;

    const hourMap = new Map<number, { trips: number; revenue: number }>();
    for (const row of rows) {
      hourMap.set(Number(row.hour_num), {
        trips: Number(row.trips ?? 0),
        revenue: Math.round(Number(row.revenue ?? 0) * 100) / 100,
      });
    }

    return Array.from({ length: 24 }, (_, hour) => {
      const stats = hourMap.get(hour) ?? { trips: 0, revenue: 0 };
      const label = `${hour.toString().padStart(2, '0')}:00`;
      return {
        hour,
        label,
        trips: stats.trips,
        revenue: stats.revenue,
      };
    });
  }

  async getPayouts(companyId: string) {
    const payouts = await this.prisma.payout.findMany({
      where: { companyId },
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

  async updateBankDetails(
    companyId: string,
    dto: {
      bankName: string;
      branchName: string;
      accountNumber: string;
      accountHolderName: string;
    },
  ) {
    const company = await this.prisma.busCompany.findUnique({
      where: { id: companyId },
    });
    if (!company) {
      throw new NotFoundException('Company not found');
    }

    const updated = await this.prisma.busCompany.update({
      where: { id: companyId },
      data: {
        bankName: dto.bankName.trim(),
        branchName: dto.branchName.trim(),
        accountNumber: dto.accountNumber.trim(),
        accountHolderName: dto.accountHolderName.trim(),
        isBankVerified: false,
      },
    });

    return {
      message: 'Bank details updated. Pending Super Admin verification.',
      bankName: updated.bankName,
      branchName: updated.branchName,
      accountNumber: updated.accountNumber,
      accountHolderName: updated.accountHolderName,
      isBankVerified: updated.isBankVerified,
    };
  }
}
