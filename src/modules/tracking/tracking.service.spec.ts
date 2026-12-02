import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { TrackingService } from './tracking.service';
import { PrismaService } from '../../core/database/prisma.service';

describe('TrackingService', () => {
  let service: TrackingService;
  const mockPrisma = {
    route: { findUnique: jest.fn() },
    liveTrack: { findMany: jest.fn() },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TrackingService,
        { provide: PrismaService, useValue: mockPrisma },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((k: string) => (k === 'ENABLE_REDIS' ? 'false' : undefined)),
          },
        },
      ],
    }).compile();

    service = module.get<TrackingService>(TrackingService);
  });

  it('computes ETA and emits 50m bus_at_station geofence event once per cooldown', async () => {
    mockPrisma.route.findUnique.mockResolvedValue({
      stops: [
        { id: 'stop-1', name: 'Pettah', latitude: 6.9355, longitude: 79.85, sortOrder: 1 },
        { id: 'stop-2', name: 'Maharagama', latitude: 6.848, longitude: 79.9265, sortOrder: 2 },
      ],
    });

    const atStop = await service.evaluateStopsAndEta(
      'drv-1',
      '593',
      6.93552,
      79.85002,
      0,
    );
    expect(atStop.nextStopName).toBe('Pettah');
    expect(atStop.etaToNextStop).toBe(0);
    expect(atStop.stationEvent).toMatchObject({ stopName: 'Pettah' });

    const duplicate = await service.evaluateStopsAndEta(
      'drv-1',
      '593',
      6.93552,
      79.85002,
      10,
    );
    expect(duplicate.stationEvent).toBeNull();
  });

  it('estimates ETA from active live bus location for request_eta', async () => {
    mockPrisma.liveTrack.findMany.mockResolvedValue([
      {
        driverId: 'drv-1',
        routeId: '593',
        busNumber: 'NB-5511',
        latitude: 6.9,
        longitude: 79.88,
        speed: 30,
        etaToNextStop: null,
      },
    ]);
    mockPrisma.route.findUnique.mockResolvedValue({
      stops: [
        { id: 'stop-2', name: 'Maharagama', latitude: 6.848, longitude: 79.9265, sortOrder: 2 },
      ],
    });

    const res = await service.estimateEtaForQuery({
      routeId: '593',
      stopName: 'Maharagama',
    });
    expect(res.routeId).toBe('593');
    expect(res.busNumber).toBe('NB-5511');
    expect(res.stopName).toBe('Maharagama');
    expect(typeof res.etaMinutes).toBe('number');
    expect(res.etaMinutes!).toBeGreaterThan(0);
  });
});
