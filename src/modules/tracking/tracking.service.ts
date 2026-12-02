import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { PrismaService } from '../../core/database/prisma.service';

interface LiveBusUpdate {
  routeId: string;
  busNumber: string | null;
  latitude: number;
  longitude: number;
  speed: number;
  heading: number;
  status: string;
  direction?: string;
  origin?: string;
  destination?: string;
  etaToNextStop: number | null;
}

@Injectable()
export class TrackingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TrackingService.name);
  private redis!: Redis;
  private flushTimer?: NodeJS.Timeout;
  private isFlushing = false;

  private readonly fallbackBuses = new Map<
    string,
    { longitude: number; latitude: number }
  >();
  private readonly fallbackBusMeta = new Map<string, string>();
  private readonly routeStopsCache = new Map<
    string,
    {
      fetchedAt: number;
      stops: Array<{
        id: string;
        name: string;
        latitude: number;
        longitude: number;
        sortOrder: number;
      }>;
    }
  >();
  private readonly geofenceCooldown = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  onModuleInit() {
    const enableRedis = this.configService.get<string>('ENABLE_REDIS');
    const isRedisDisabled =
      enableRedis !== undefined
        ? enableRedis !== 'true'
        : this.configService.get<string>('DISABLE_REDIS') === 'true';

    if (isRedisDisabled) {
      this.logger.log(
        'Redis integration is disabled (using in-memory telemetry tracking).',
      );

      this.flushTimer = setInterval(() => {
        this.flushToPostgres().catch((err) => {
          this.logger.error(
            'Failed to flush live bus positions during interval',
            String(err),
          );
        });
      }, 30000);
      return;
    }

    const redisUrl =
      this.configService.get<string>('REDIS_URL') || 'redis://localhost:6379';

    this.redis = new Redis(redisUrl, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy(times) {
        return Math.min(times * 1000, 10000);
      },
    });

    this.redis.on('error', (err) => {
      this.logger.debug(`Redis offline: ${err.message}`);
    });

    this.redis.on('connect', () => {
      this.logger.log('Successfully connected to Redis tracking server');
    });

    this.flushTimer = setInterval(() => {
      this.flushToPostgres().catch((err) => {
        this.logger.error(
          'Failed to flush live bus positions during interval',
          String(err),
        );
      });
    }, 30000);
  }

  async onModuleDestroy() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
    }
    if (this.redis) {
      try {
        await this.redis.quit();
      } catch {
        this.redis.disconnect();
      }
    }
  }

  private isRedisConnected(): boolean {
    return this.redis && this.redis.status === 'ready';
  }

  async ingestLocation(driverId: string, payload: LiveBusUpdate) {
    if (this.isRedisConnected()) {
      try {
        await this.redis.geoadd(
          'live_buses',
          payload.longitude,
          payload.latitude,
          driverId,
        );
        await this.redis.hset(
          'live_bus_meta',
          driverId,
          JSON.stringify({
            routeId: payload.routeId,
            busNumber: payload.busNumber,
            speed: payload.speed,
            heading: payload.heading,
            status: payload.status,
            direction: payload.direction || 'FORWARD',
            origin: payload.origin || null,
            destination: payload.destination || null,
            etaToNextStop: payload.etaToNextStop,
            updatedAt: Date.now(),
          }),
        );
        return;
      } catch (err) {
        this.logger.warn(`Redis write failed, falling back to memory: ${err}`);
      }
    }

    this.fallbackBuses.set(driverId, {
      longitude: payload.longitude,
      latitude: payload.latitude,
    });
    this.fallbackBusMeta.set(
      driverId,
      JSON.stringify({
        routeId: payload.routeId,
        busNumber: payload.busNumber,
        speed: payload.speed,
        heading: payload.heading,
        status: payload.status,
        direction: payload.direction || 'FORWARD',
        origin: payload.origin || null,
        destination: payload.destination || null,
        etaToNextStop: payload.etaToNextStop,
        updatedAt: Date.now(),
      }),
    );

    this.prisma.liveTrack
      .upsert({
        where: { driverId },
        create: {
          driverId,
          routeId: payload.routeId,
          busNumber: payload.busNumber,
          latitude: payload.latitude,
          longitude: payload.longitude,
          speed: payload.speed,
          heading: payload.heading,
          status: payload.status,
          direction: payload.direction || 'FORWARD',
          origin: payload.origin || null,
          destination: payload.destination || null,
          etaToNextStop: payload.etaToNextStop,
          lastUpdated: new Date(),
        },
        update: {
          routeId: payload.routeId,
          busNumber: payload.busNumber,
          latitude: payload.latitude,
          longitude: payload.longitude,
          speed: payload.speed,
          heading: payload.heading,
          status: payload.status,
          direction: payload.direction || 'FORWARD',
          origin: payload.origin || null,
          destination: payload.destination || null,
          etaToNextStop: payload.etaToNextStop,
          lastUpdated: new Date(),
        },
      })
      .catch(() => {});
  }

  async clearDriverLocation(driverId: string) {
    const promises: Promise<any>[] = [
      this.prisma.liveTrack
        .updateMany({
          where: { driverId },
          data: { status: 'OFFLINE', lastUpdated: new Date() },
        })
        .catch(() => {}),
    ];

    if (this.isRedisConnected()) {
      promises.push(
        this.redis.zrem('live_buses', driverId).catch(() => {}),
        this.redis.hdel('live_bus_meta', driverId).catch(() => {}),
      );
    } else {
      this.fallbackBuses.delete(driverId);
      this.fallbackBusMeta.delete(driverId);
    }

    await Promise.all(promises);
  }

  async getLiveByRoute(routeId: string) {
    const tracks = await this.prisma.liveTrack.findMany({
      where: { routeId },
      orderBy: { lastUpdated: 'desc' },
    });

    return tracks.map((t) => ({
      ...t,
      _id: t.id,
      location: {
        type: 'Point',
        coordinates: [t.longitude, t.latitude],
      },
    }));
  }

  private async flushToPostgres() {
    if (this.isFlushing) {
      return;
    }
    this.isFlushing = true;

    try {
      let driverIds: string[] = [];
      let positions: (string | null)[][] = [];
      let metaPayloads: (string | null)[] = [];

      if (this.isRedisConnected()) {
        try {
          driverIds = await this.redis.hkeys('live_bus_meta');
          if (driverIds.length > 0) {
            const geoposResult = await this.redis.geopos(
              'live_buses',
              ...driverIds,
            );
            positions = geoposResult.map((p) =>
              p ? [p[0], p[1]] : [null, null],
            );
            metaPayloads = await this.redis.hmget(
              'live_bus_meta',
              ...driverIds,
            );
          }
        } catch (err) {
          this.logger.warn(
            `Redis read during flush failed, falling back to memory: ${err}`,
          );
          driverIds = Array.from(this.fallbackBusMeta.keys());
          positions = driverIds.map((d) => {
            const b = this.fallbackBuses.get(d);
            return b
              ? [b.longitude.toString(), b.latitude.toString()]
              : [null, null];
          });
          metaPayloads = driverIds.map(
            (d) => this.fallbackBusMeta.get(d) ?? null,
          );
        }
      } else {
        driverIds = Array.from(this.fallbackBusMeta.keys());
        positions = driverIds.map((d) => {
          const b = this.fallbackBuses.get(d);
          return b
            ? [b.longitude.toString(), b.latitude.toString()]
            : [null, null];
        });
        metaPayloads = driverIds.map(
          (d) => this.fallbackBusMeta.get(d) ?? null,
        );
      }

      if (driverIds.length === 0) {
        return;
      }

      const upserts = driverIds.reduce((ops, driverId, index) => {
        const position = positions[index];
        const metaRaw = metaPayloads[index];
        if (!position || !metaRaw) {
          return ops;
        }

        const [lngRaw, latRaw] = position;
        if (lngRaw == null || latRaw == null) {
          return ops;
        }
        const longitude = parseFloat(lngRaw);
        const latitude = parseFloat(latRaw);
        if (Number.isNaN(longitude) || Number.isNaN(latitude)) {
          return ops;
        }

        let meta: any;
        try {
          meta = JSON.parse(metaRaw);
        } catch {
          return ops;
        }

        const updatedAt = meta.updatedAt
          ? new Date(meta.updatedAt)
          : new Date();

        ops.push(
          this.prisma.liveTrack.upsert({
            where: { driverId },
            create: {
              driverId,
              routeId: meta.routeId,
              busNumber: meta.busNumber ?? null,
              latitude,
              longitude,
              speed: meta.speed ?? 0,
              heading: meta.heading ?? 0,
              status: meta.status ?? 'ACTIVE',
              direction: meta.direction || 'FORWARD',
              origin: meta.origin || null,
              destination: meta.destination || null,
              etaToNextStop: meta.etaToNextStop ?? null,
              lastUpdated: updatedAt,
            },
            update: {
              routeId: meta.routeId,
              busNumber: meta.busNumber ?? null,
              latitude,
              longitude,
              speed: meta.speed ?? 0,
              heading: meta.heading ?? 0,
              status: meta.status ?? 'ACTIVE',
              direction: meta.direction || 'FORWARD',
              origin: meta.origin || null,
              destination: meta.destination || null,
              etaToNextStop: meta.etaToNextStop ?? null,
              lastUpdated: updatedAt,
            },
          }),
        );
        return ops;
      }, [] as Promise<any>[]);

      if (upserts.length > 0) {
        await Promise.allSettled(upserts);
      }
    } catch (error) {
      this.logger.error('Failed to flush live bus positions', String(error));
    } finally {
      this.isFlushing = false;
    }
  }

  private async getStopsForRoute(routeId: string) {
    const key = routeId.trim().toUpperCase();
    const cached = this.routeStopsCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < 5 * 60 * 1000) {
      return cached.stops;
    }

    const route = await this.prisma.route.findUnique({
      where: { routeId: key },
      include: { stops: { orderBy: { sortOrder: 'asc' } } },
    });

    const stops = (route?.stops ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      latitude: s.latitude,
      longitude: s.longitude,
      sortOrder: s.sortOrder,
    }));

    this.routeStopsCache.set(key, { fetchedAt: Date.now(), stops });
    return stops;
  }

  private haversineKm(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
  }

  async evaluateStopsAndEta(
    driverId: string,
    routeId: string,
    latitude: number,
    longitude: number,
    speedKmh: number,
  ): Promise<{
    etaToNextStop: number | null;
    nextStopName: string | null;
    stationEvent: { stopName: string; distanceMeters: number } | null;
  }> {
    const stops = await this.getStopsForRoute(routeId);
    if (!stops.length) {
      return { etaToNextStop: null, nextStopName: null, stationEvent: null };
    }

    let nearest = stops[0];
    let minKm = this.haversineKm(
      latitude,
      longitude,
      stops[0].latitude,
      stops[0].longitude,
    );

    for (let i = 1; i < stops.length; i++) {
      const distKm = this.haversineKm(
        latitude,
        longitude,
        stops[i].latitude,
        stops[i].longitude,
      );
      if (distKm < minKm) {
        minKm = distKm;
        nearest = stops[i];
      }
    }

    const distanceMeters = Math.round(minKm * 1000);
    const effectiveSpeed = Math.max(Number.isFinite(speedKmh) ? speedKmh : 0, 20);
    const etaToNextStop =
      distanceMeters <= 50
        ? 0
        : Math.max(0.5, Math.round((minKm / effectiveSpeed) * 60 * 10) / 10);

    let stationEvent: { stopName: string; distanceMeters: number } | null = null;
    if (distanceMeters <= 50) {
      const cooldownKey = `${driverId}:${nearest.id}`;
      const lastEmitted = this.geofenceCooldown.get(cooldownKey) ?? 0;
      if (Date.now() - lastEmitted > 60 * 1000) {
        this.geofenceCooldown.set(cooldownKey, Date.now());
        stationEvent = { stopName: nearest.name, distanceMeters };
      }
    }

    return { etaToNextStop, nextStopName: nearest.name, stationEvent };
  }

  async estimateEtaForQuery(query: {
    routeId?: string;
    driverId?: string;
    lat?: number;
    lng?: number;
    stopName?: string;
  }) {
    const routeId = query?.routeId?.trim();
    if (!routeId && !query?.driverId) {
      return { etaMinutes: null, message: 'routeId or driverId is required' };
    }

    const liveBuses = await this.prisma.liveTrack.findMany({
      where: {
        ...(query.driverId ? { driverId: query.driverId } : {}),
        ...(routeId ? { routeId } : {}),
        status: { not: 'OFFLINE' },
      },
      orderBy: { lastUpdated: 'desc' },
    });

    if (!liveBuses.length) {
      return {
        etaMinutes: null,
        routeId: routeId ?? null,
        message: 'No active buses on this route right now',
      };
    }

    const activeBus = liveBuses[0];
    let targetLat = Number(query.lat);
    let targetLng = Number(query.lng);
    let stopName = query.stopName?.trim() || null;

    if (!Number.isFinite(targetLat) || !Number.isFinite(targetLng)) {
      const stops = await this.getStopsForRoute(activeBus.routeId);
      const matched = stopName
        ? stops.find((s) => s.name.toLowerCase() === stopName!.toLowerCase())
        : null;
      if (matched) {
        targetLat = matched.latitude;
        targetLng = matched.longitude;
        stopName = matched.name;
      } else if (stops.length > 0) {
        const evaluated = await this.evaluateStopsAndEta(
          activeBus.driverId,
          activeBus.routeId,
          activeBus.latitude,
          activeBus.longitude,
          activeBus.speed,
        );
        return {
          etaMinutes: evaluated.etaToNextStop,
          routeId: activeBus.routeId,
          driverId: activeBus.driverId,
          busNumber: activeBus.busNumber,
          stopName: evaluated.nextStopName,
        };
      } else {
        return {
          etaMinutes: activeBus.etaToNextStop ?? null,
          routeId: activeBus.routeId,
          driverId: activeBus.driverId,
          busNumber: activeBus.busNumber,
          stopName: null,
        };
      }
    }

    const distKm = this.haversineKm(
      activeBus.latitude,
      activeBus.longitude,
      targetLat,
      targetLng,
    );
    const effectiveSpeed = Math.max(activeBus.speed || 0, 20);
    const etaMinutes = Math.max(
      0,
      Math.round((distKm / effectiveSpeed) * 60 * 10) / 10,
    );

    return {
      etaMinutes,
      distanceKm: Math.round(distKm * 100) / 100,
      routeId: activeBus.routeId,
      driverId: activeBus.driverId,
      busNumber: activeBus.busNumber,
      stopName,
    };
  }
}
