import { Test, TestingModule } from '@nestjs/testing';
import { CompanyService } from './company.service';
import { PrismaService } from '../../core/database/prisma.service';

describe('CompanyService', () => {
  let service: CompanyService;
  const mockPrisma = {
    driver: { findMany: jest.fn() },
    journey: { groupBy: jest.fn() },
    $queryRaw: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CompanyService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<CompanyService>(CompanyService);
  });

  it('enriches company drivers with all-time and today trip/revenue totals', async () => {
    mockPrisma.driver.findMany.mockResolvedValue([
      { id: 'drv-1', driverId: 'DR-1', fullName: 'Kamal', isOnShift: true },
      { id: 'drv-2', driverId: 'DR-2', fullName: 'Nimal', isOnShift: false },
    ]);
    mockPrisma.journey.groupBy
      .mockResolvedValueOnce([
        { driverId: 'drv-1', _count: { _all: 14 }, _sum: { fareCalculated: '2800.00' } },
      ])
      .mockResolvedValueOnce([
        { driverId: 'drv-1', _count: { _all: 3 }, _sum: { fareCalculated: '600.00' } },
      ]);

    const drivers = await service.getDrivers('co-1');
    expect(drivers).toHaveLength(2);
    expect(drivers[0]).toMatchObject({
      id: 'drv-1',
      totalTrips: 14,
      totalRevenue: 2800,
      todayTrips: 3,
      todayRevenue: 600,
    });
    expect(drivers[1]).toMatchObject({
      id: 'drv-2',
      totalTrips: 0,
      totalRevenue: 0,
      todayTrips: 0,
      todayRevenue: 0,
    });
  });

  it('returns 24 hourly buckets populated from SQL peak-hours aggregation', async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { hour_num: 8, trips: 12n, revenue: '1850.50' },
      { hour_num: 17, trips: 9n, revenue: '1400.00' },
    ]);

    const buckets = await service.getPeakHours('co-1');
    expect(buckets).toHaveLength(24);
    expect(buckets[8]).toEqual({
      hour: 8,
      label: '08:00',
      trips: 12,
      revenue: 1850.5,
    });
    expect(buckets[17]).toEqual({
      hour: 17,
      label: '17:00',
      trips: 9,
      revenue: 1400,
    });
    expect(buckets[0]).toEqual({ hour: 0, label: '00:00', trips: 0, revenue: 0 });
  });
});
