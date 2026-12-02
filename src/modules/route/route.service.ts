import {
  Injectable,
  Logger,
  OnModuleInit,
  NotFoundException,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../../core/database/prisma.service';

@Injectable()
export class RouteService implements OnModuleInit {
  private readonly logger = new Logger(RouteService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    const count = await this.prisma.route.count();
    if (count === 0) {
      this.logger.log(
        'Route registry is empty. Seeding Route 593 (Kandy - Matale)...',
      );

      let highResPath: [number, number][] = [];
      try {
        const jsonPath = path.join(
          __dirname,
          '../../../../scripts/route-593-highres.json',
        );
        if (fs.existsSync(jsonPath)) {
          highResPath = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        }
      } catch {
        this.logger.warn(
          'Could not read route-593-highres.json, using built-in fallback coordinates',
        );
      }

      const defaultPath =
        highResPath.length > 0
          ? highResPath
          : [
              [80.6337, 7.2906],
              [80.6225, 7.3248],
              [80.6186, 7.3686],
              [80.6033, 7.4111],
              [80.6094, 7.4475],
              [80.6234, 7.4675],
            ];

      await this.prisma.route.create({
        data: {
          routeId: '593',
          routeName: 'Kandy - Matale',
          startTerminal: 'Kandy',
          endTerminal: 'Matale',
          baseFare: 50.0,
          ratePerKm: 12.0,
          pathCoordinates: defaultPath,
          stops: {
            create: [
              {
                name: 'Kandy',
                distanceFromStart: 0.0,
                longitude: 80.6337,
                latitude: 7.2906,
                sortOrder: 0,
              },
              {
                name: 'Katugastota',
                distanceFromStart: 4.0,
                longitude: 80.6225,
                latitude: 7.3248,
                sortOrder: 1,
              },
              {
                name: 'Akurana',
                distanceFromStart: 10.9,
                longitude: 80.6186,
                latitude: 7.3686,
                sortOrder: 2,
              },
              {
                name: 'Alawathugoda',
                distanceFromStart: 16.5,
                longitude: 80.6033,
                latitude: 7.4111,
                sortOrder: 3,
              },
              {
                name: 'Alwala (Elwala)',
                distanceFromStart: 21.7,
                longitude: 80.6094,
                latitude: 7.4475,
                sortOrder: 4,
              },
              {
                name: 'Matale',
                distanceFromStart: 25.7,
                longitude: 80.6234,
                latitude: 7.4675,
                sortOrder: 5,
              },
            ],
          },
        },
      });

      this.logger.log('Route 593 (Kandy - Matale) successfully seeded.');
    }
  }

  async findAll() {
    const routes = await this.prisma.route.findMany({
      include: { stops: { orderBy: { sortOrder: 'asc' } } },
      orderBy: { routeId: 'asc' },
    });
    return routes.map((r) => this.formatRouteResponse(r));
  }

  async findByRouteId(routeId: string) {
    const route = await this.prisma.route.findUnique({
      where: { routeId: routeId.toUpperCase() },
      include: { stops: { orderBy: { sortOrder: 'asc' } } },
    });
    if (!route) {
      throw new NotFoundException(`Route ${routeId} not found`);
    }
    return this.formatRouteResponse(route);
  }

  async createOrUpdate(dto: any) {
    const formattedRouteId = String(dto.routeId).toUpperCase().trim();
    const pathCoords = Array.isArray(dto.path?.coordinates)
      ? dto.path.coordinates
      : Array.isArray(dto.pathCoordinates)
        ? dto.pathCoordinates
        : [];
    const stopsInput: any[] = Array.isArray(dto.stops) ? dto.stops : [];

    const saved = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.route.findUnique({
        where: { routeId: formattedRouteId },
      });

      if (existing) {
        await tx.routeStop.deleteMany({ where: { routeRefId: existing.id } });
        return tx.route.update({
          where: { id: existing.id },
          data: {
            routeName: dto.routeName ?? existing.routeName,
            startTerminal: dto.startTerminal ?? existing.startTerminal,
            endTerminal: dto.endTerminal ?? existing.endTerminal,
            baseFare: dto.baseFare ?? existing.baseFare,
            ratePerKm: dto.ratePerKm ?? existing.ratePerKm,
            pathCoordinates:
              pathCoords.length > 0 ? pathCoords : existing.pathCoordinates,
            stops: {
              create: stopsInput.map((s, idx) => ({
                name: s.name,
                distanceFromStart: Number(s.distanceFromStart ?? 0),
                longitude: Number(
                  s.location?.coordinates?.[0] ?? s.longitude ?? 0,
                ),
                latitude: Number(
                  s.location?.coordinates?.[1] ?? s.latitude ?? 0,
                ),
                sortOrder: idx,
              })),
            },
          },
          include: { stops: { orderBy: { sortOrder: 'asc' } } },
        });
      }

      return tx.route.create({
        data: {
          routeId: formattedRouteId,
          routeName: dto.routeName,
          startTerminal: dto.startTerminal,
          endTerminal: dto.endTerminal,
          baseFare: Number(dto.baseFare ?? 50),
          ratePerKm: Number(dto.ratePerKm ?? 12),
          pathCoordinates: pathCoords,
          stops: {
            create: stopsInput.map((s, idx) => ({
              name: s.name,
              distanceFromStart: Number(s.distanceFromStart ?? 0),
              longitude: Number(
                s.location?.coordinates?.[0] ?? s.longitude ?? 0,
              ),
              latitude: Number(s.location?.coordinates?.[1] ?? s.latitude ?? 0),
              sortOrder: idx,
            })),
          },
        },
        include: { stops: { orderBy: { sortOrder: 'asc' } } },
      });
    });

    return this.formatRouteResponse(saved);
  }

  async delete(routeId: string): Promise<void> {
    const formatted = routeId.toUpperCase();
    const existing = await this.prisma.route.findUnique({
      where: { routeId: formatted },
    });
    if (!existing) {
      throw new NotFoundException(`Route ${routeId} not found`);
    }
    await this.prisma.route.delete({ where: { id: existing.id } });
  }

  private formatRouteResponse(route: any) {
    return {
      id: route.id,
      _id: route.id,
      routeId: route.routeId,
      routeName: route.routeName,
      startTerminal: route.startTerminal,
      endTerminal: route.endTerminal,
      baseFare: Number(route.baseFare),
      ratePerKm: Number(route.ratePerKm),
      stops: (route.stops || []).map((s: any) => ({
        id: s.id,
        name: s.name,
        distanceFromStart: s.distanceFromStart,
        location: {
          type: 'Point',
          coordinates: [s.longitude, s.latitude],
        },
      })),
      path: {
        type: 'LineString',
        coordinates: Array.isArray(route.pathCoordinates)
          ? route.pathCoordinates
          : [],
      },
      createdAt: route.createdAt,
      updatedAt: route.updatedAt,
    };
  }
}
