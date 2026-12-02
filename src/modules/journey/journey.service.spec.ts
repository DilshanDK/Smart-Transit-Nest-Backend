import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { JourneyService } from './journey.service';
import { PrismaService } from '../../core/database/prisma.service';
import { WalletLedgerService } from '../payment/services/wallet-ledger.service';
import { NotificationsService } from '../notifications/notifications.service';

describe('JourneyService', () => {
  let service: JourneyService;
  let prisma: {
    driver: { findUnique: jest.Mock };
    passenger: { findUnique: jest.Mock };
    journey: {
      findFirst: jest.Mock;
      create: jest.Mock;
      findMany: jest.Mock;
      updateMany: jest.Mock;
    };
    route: { findUnique: jest.Mock };
    $transaction: jest.Mock;
  };
  let walletLedgerService: {
    deductFare: jest.Mock;
    emitWalletUpdated: jest.Mock;
  };
  let configGet: jest.Mock;

  beforeEach(async () => {
    prisma = {
      driver: { findUnique: jest.fn() },
      passenger: { findUnique: jest.fn() },
      journey: {
        findFirst: jest.fn(),
        create: jest.fn(),
        findMany: jest.fn(),
        updateMany: jest.fn(),
      },
      route: { findUnique: jest.fn() },
      $transaction: jest.fn(),
    };
    walletLedgerService = {
      deductFare: jest.fn(),
      emitWalletUpdated: jest.fn(),
    };
    configGet = jest.fn((key: string) => {
      if (key === 'USE_MOCK_LOCATION') return 'false';
      if (key === 'NODE_ENV') return 'test';
      if (key === 'GOOGLE_MAPS_API_KEY') return undefined;
      return 'test-secret';
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        JourneyService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: JwtService,
          useValue: {
            signAsync: jest.fn(),
            verifyAsync: jest.fn().mockResolvedValue({ sub: 'pax-1' }),
          },
        },
        {
          provide: ConfigService,
          useValue: { get: configGet },
        },
        { provide: WalletLedgerService, useValue: walletLedgerService },
        {
          provide: NotificationsService,
          useValue: { notifyPassenger: jest.fn().mockResolvedValue(true) },
        },
      ],
    }).compile();

    service = module.get<JourneyService>(JourneyService);
  });

  it('rejects tap when driver is off shift', async () => {
    prisma.driver.findUnique.mockResolvedValue({
      id: 'drv-1',
      isOnShift: false,
    });

    await expect(
      service.processTap(
        { token: 'NFC-1', mode: 'NFC', latitude: 7.29, longitude: 80.63 },
        'drv-1',
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('uses driver assignedRouteId on TAP_ON', async () => {
    prisma.driver.findUnique.mockResolvedValue({
      id: 'drv-1',
      isOnShift: true,
      companyId: 'co-1',
      assignedRouteId: '593',
      currentBusRegistration: 'CP-1234',
    });
    prisma.passenger.findUnique.mockResolvedValue({ id: 'pax-1' });
    prisma.journey.findFirst.mockResolvedValue(null);
    prisma.journey.create.mockImplementation(({ data }) =>
      Promise.resolve({ id: 'jrn-1', ...data }),
    );

    const res = await service.processTap(
      { token: 'NFC-1', mode: 'NFC', latitude: 7.2906, longitude: 80.6337 },
      'drv-1',
    );

    expect(res.event).toBe('TAP_ON');
    expect(res.journey.routeId).toBe('593');
    expect(prisma.journey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ routeId: '593' }),
      }),
    );
  });

  it('calculates fare from PostgreSQL route baseFare and ratePerKm on TAP_OFF', async () => {
    prisma.driver.findUnique.mockResolvedValue({
      id: 'drv-1',
      isOnShift: true,
      companyId: 'co-1',
      assignedRouteId: '593',
    });
    prisma.passenger.findUnique.mockResolvedValue({ id: 'pax-1' });
    prisma.journey.findFirst.mockResolvedValue({
      id: 'jrn-1',
      passengerId: 'pax-1',
      routeId: '593',
      startLat: 7.2906,
      startLng: 80.6337,
      startTimestamp: new Date(),
      status: 'IN_PROGRESS',
    });
    prisma.route.findUnique.mockResolvedValue({
      baseFare: '60.00',
      ratePerKm: '20.00',
    });

    const mockTx = {
      journey: {
        update: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            id: 'jrn-1',
            distanceKm: data.distanceKm,
            startTimestamp: new Date(),
            endTimestamp: data.endTimestamp,
          }),
        ),
      },
    };
    walletLedgerService.deductFare.mockResolvedValue({
      transaction: { id: 'tx-1' },
      remainingBalance: 900,
    });
    prisma.$transaction.mockImplementation((cb) => cb(mockTx));

    const res = await service.processTap(
      { token: 'NFC-1', mode: 'NFC', latitude: 7.3248, longitude: 80.6225 },
      'drv-1',
    );

    expect(res.event).toBe('TAP_OFF');
    expect(res.calculationMethod).toBe('ELAPSED_TIME_FALLBACK');
    expect(prisma.route.findUnique).toHaveBeenCalledWith({
      where: { routeId: '593' },
      select: { baseFare: true, ratePerKm: true },
    });
    expect(res.fare).toBeGreaterThan(60);
    expect(walletLedgerService.deductFare).toHaveBeenCalledWith(
      'pax-1',
      expect.any(Number),
      'co-1',
      'jrn-1',
      mockTx,
    );
    expect(walletLedgerService.emitWalletUpdated).toHaveBeenCalledWith(
      'pax-1',
      900,
    );
  });

  it('rejects TAP_ON with 402 when wallet balance is below route baseFare', async () => {
    prisma.driver.findUnique.mockResolvedValue({
      id: 'drv-1',
      isOnShift: true,
      companyId: 'co-1',
      assignedRouteId: '593',
    });
    prisma.passenger.findUnique.mockResolvedValue({
      id: 'pax-1',
      walletBalance: '25.00',
    });
    prisma.journey.findFirst.mockResolvedValue(null);
    prisma.route.findUnique.mockResolvedValue({
      baseFare: '50.00',
      ratePerKm: '15.00',
    });

    await expect(
      service.processTap(
        { token: 'NFC-1', mode: 'NFC', latitude: 7.29, longitude: 80.63 },
        'drv-1',
      ),
    ).rejects.toMatchObject({ status: 402 });
  });

  it('uses Google Distance Matrix road distance when API key and response succeed', async () => {
    configGet.mockImplementation((key: string) => {
      if (key === 'USE_MOCK_LOCATION') return 'false';
      if (key === 'NODE_ENV') return 'development';
      if (key === 'GOOGLE_MAPS_API_KEY') return 'maps-key';
      return 'test-secret';
    });
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        status: 'OK',
        rows: [{ elements: [{ status: 'OK', distance: { value: 5200 } }] }],
      }),
    } as Response);

    prisma.driver.findUnique.mockResolvedValue({
      id: 'drv-1',
      isOnShift: true,
      companyId: 'co-1',
      assignedRouteId: '593',
    });
    prisma.passenger.findUnique.mockResolvedValue({ id: 'pax-1' });
    prisma.journey.findFirst.mockResolvedValue({
      id: 'jrn-1',
      passengerId: 'pax-1',
      routeId: '593',
      startLat: 7.2906,
      startLng: 80.6337,
      startTimestamp: new Date(),
      status: 'IN_PROGRESS',
    });
    prisma.route.findUnique.mockResolvedValue({
      baseFare: '50.00',
      ratePerKm: '10.00',
    });
    walletLedgerService.deductFare.mockResolvedValue({
      transaction: { id: 'tx-2' },
      remainingBalance: 400,
    });
    const mockTx = {
      journey: {
        update: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            id: 'jrn-1',
            distanceKm: data.distanceKm,
            startTimestamp: new Date(),
            endTimestamp: data.endTimestamp,
          }),
        ),
      },
    };
    prisma.$transaction.mockImplementation((cb) => cb(mockTx));

    const res = await service.processTap(
      { token: 'NFC-1', mode: 'NFC', latitude: 7.32, longitude: 80.62 },
      'drv-1',
    );
    fetchSpy.mockRestore();

    expect(res.calculationMethod).toBe('GOOGLE_MAPS');
    expect(res.journey.distanceKm).toBe(5.2);
    expect(res.fare).toBeCloseTo(102, 2);
  });
});
