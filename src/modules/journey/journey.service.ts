import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../core/database/prisma.service';
import { WalletLedgerService } from '../payment/services/wallet-ledger.service';
import { NotificationsService } from '../notifications/notifications.service';
import { TapDto } from './dto/tap.dto';

@Injectable()
export class JourneyService {
  private readonly logger = new Logger(JourneyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly walletLedgerService: WalletLedgerService,
    private readonly notificationsService: NotificationsService,
  ) {}

  async generateQrToken(passengerId: string): Promise<string> {
    const payload = { sub: passengerId };
    const secret = this.configService.get<string>('QR_JWT_SECRET');
    return this.jwtService.signAsync(payload, {
      secret,
      expiresIn: '30s',
    });
  }

  async processTap(tapDto: TapDto, driverId: string): Promise<any> {
    const driver = await this.prisma.driver.findUnique({
      where: { id: driverId },
    });
    if (!driver) {
      throw new NotFoundException('Driver not found');
    }
    if (!driver.isOnShift) {
      throw new ForbiddenException(
        'Driver is not currently on an active shift',
      );
    }

    let passengerId: string;
    let passengerRecord: { id: string; walletBalance?: unknown } | null = null;
    if (tapDto.mode === 'QR') {
      try {
        const secret = this.configService.get<string>('QR_JWT_SECRET');
        const payload = await this.jwtService.verifyAsync(tapDto.token, {
          secret,
          ignoreExpiration: tapDto.offlineTimestamp ? true : false,
        });
        passengerId = payload.sub;
      } catch {
        throw new BadRequestException('Invalid or expired QR ticket');
      }
    } else {
      const passenger = await this.prisma.passenger.findUnique({
        where: { nfcUid: tapDto.token },
      });
      if (!passenger) {
        throw new NotFoundException(
          'NFC card is not registered to any passenger',
        );
      }
      passengerId = passenger.id;
      passengerRecord = passenger;
    }

    const activeJourney = await this.prisma.journey.findFirst({
      where: {
        passengerId,
        status: 'IN_PROGRESS',
      },
      orderBy: { startTimestamp: 'desc' },
    });

    if (!activeJourney) {
      const useMock =
        this.configService.get<string>('USE_MOCK_LOCATION') === 'true';
      const startLng = useMock ? 79.8612 : tapDto.longitude;
      const startLat = useMock ? 6.9271 : tapDto.latitude;
      const routeId =
        driver.assignedRouteId?.trim() ||
        (driver.currentBusRegistration
          ? `Bus ${driver.currentBusRegistration}`
          : 'Route 120');

      const { baseFare: minBoardBalance } = await this.getRoutePricing(routeId);
      if (!passengerRecord) {
        passengerRecord = await this.prisma.passenger.findUnique({
          where: { id: passengerId },
          select: { id: true, walletBalance: true },
        });
        if (!passengerRecord) {
          throw new NotFoundException(`Passenger ${passengerId} not found`);
        }
      }
      if (
        passengerRecord.walletBalance !== undefined &&
        passengerRecord.walletBalance !== null &&
        Number(passengerRecord.walletBalance) < minBoardBalance
      ) {
        throw new HttpException(
          `Insufficient wallet balance. Minimum LKR ${minBoardBalance.toFixed(2)} required to board.`,
          HttpStatus.PAYMENT_REQUIRED,
        );
      }

      const journey = await this.prisma.journey.create({
        data: {
          passengerId,
          driverId,
          routeId,
          startLat,
          startLng,
          startTimestamp: tapDto.offlineTimestamp
            ? new Date(tapDto.offlineTimestamp)
            : new Date(),
          status: 'IN_PROGRESS',
        },
      });

      const notification = await this.notificationsService.notifyPassenger(
        passengerId,
        {
          title: 'Journey started',
          body: `Boarded ${journey.routeId}`,
          data: {
            event: 'TAP_ON',
            journeyId: journey.id,
            routeId: journey.routeId ?? '',
          },
        },
      );

      return {
        event: 'TAP_ON',
        message: 'Tap On Successful',
        notification,
        journey: {
          id: journey.id,
          _id: journey.id,
          startTimestamp: journey.startTimestamp,
          routeId: journey.routeId,
        },
      };
    }

    const useMock =
      this.configService.get<string>('USE_MOCK_LOCATION') === 'true';
    const endLng = useMock ? 79.872 : tapDto.longitude;
    const endLat = useMock ? 6.935 : tapDto.latitude;

    const { distanceKm, calculationMethod } = await this.resolveTripDistance(
      activeJourney.startLat,
      activeJourney.startLng,
      endLat,
      endLng,
    );

    const { baseFare, ratePerKm } = await this.getRoutePricing(
      activeJourney.routeId,
    );

    const fare = baseFare + distanceKm * ratePerKm;
    const endTimestamp = tapDto.offlineTimestamp
      ? new Date(tapDto.offlineTimestamp)
      : new Date();
    const roundedDistance = parseFloat(distanceKm.toFixed(2));
    const fareStr = fare.toFixed(2);

    const { updatedJourney, remainingBalance } = await this.prisma.$transaction(
      async (tx) => {
        const { transaction, remainingBalance: balanceAfter } =
          await this.walletLedgerService.deductFare(
            passengerId,
            fare,
            driver.companyId,
            activeJourney.id,
            tx,
          );

        const updated = await tx.journey.update({
          where: { id: activeJourney.id },
          data: {
            endLat,
            endLng,
            endTimestamp,
            distanceKm: roundedDistance,
            fareCalculated: fareStr,
            status: 'COMPLETED',
            paymentTransactionId: transaction.id,
            calculationMethod,
          },
        });

        return { updatedJourney: updated, remainingBalance: balanceAfter };
      },
    );

    this.walletLedgerService.emitWalletUpdated?.(
      passengerId,
      remainingBalance,
    );

    const notification = await this.notificationsService.notifyPassenger(
      passengerId,
      {
        title: 'Journey completed',
        body: `Fare LKR ${fare.toFixed(2)} for ${distanceKm.toFixed(2)} km`,
        data: {
          event: 'TAP_OFF',
          journeyId: updatedJourney.id,
          fare: fare.toFixed(2),
          distanceKm: distanceKm.toFixed(2),
        },
      },
    );

    if (remainingBalance < 50) {
      try {
        await this.notificationsService.notifyPassenger(passengerId, {
          title: 'Low Wallet Balance',
          body: `Your wallet balance is LKR ${remainingBalance.toFixed(2)}. Please reload soon.`,
          data: {
            event: 'LOW_BALANCE',
            balance: remainingBalance.toFixed(2),
          },
        });
      } catch (err: any) {
        this.logger.error(
          `Failed to send low balance notification: ${err.message}`,
        );
      }
    }

    return {
      event: 'TAP_OFF',
      message: 'Tap Off Successful',
      fare,
      calculationMethod,
      notification,
      journey: {
        id: updatedJourney.id,
        _id: updatedJourney.id,
        distanceKm: updatedJourney.distanceKm,
        fareCalculated: fare,
        calculationMethod,
        startTimestamp: updatedJourney.startTimestamp,
        endTimestamp: updatedJourney.endTimestamp,
      },
    };
  }

  @Cron(CronExpression.EVERY_HOUR)
  async autoCloseStaleJourneys(): Promise<number> {
    const cutoff = new Date(Date.now() - 6 * 60 * 60 * 1000);
    const result = await this.prisma.journey.updateMany({
      where: {
        status: 'IN_PROGRESS',
        startTimestamp: { lt: cutoff },
      },
      data: {
        status: 'FAILED',
        endTimestamp: new Date(),
      },
    });
    if (result.count > 0) {
      this.logger.warn(`Auto-closed ${result.count} stale IN_PROGRESS journey(s).`);
    }
    return result.count;
  }

  private async getRoutePricing(
    routeId?: string | null,
  ): Promise<{ baseFare: number; ratePerKm: number }> {
    let baseFare = 50.0;
    let ratePerKm = 10.0;
    if (routeId) {
      const route = await this.prisma.route.findUnique({
        where: { routeId: routeId.toUpperCase() },
        select: { baseFare: true, ratePerKm: true },
      });
      if (route) {
        baseFare = Number(route.baseFare);
        ratePerKm = Number(route.ratePerKm);
      }
    }
    return { baseFare, ratePerKm };
  }

  private async resolveTripDistance(
    startLat: number,
    startLng: number,
    endLat: number,
    endLng: number,
  ): Promise<{
    distanceKm: number;
    calculationMethod: 'GOOGLE_MAPS' | 'ELAPSED_TIME_FALLBACK';
  }> {
    const apiKey = this.configService.get<string>('GOOGLE_MAPS_API_KEY')?.trim();
    const isTestEnv = this.configService.get<string>('NODE_ENV') === 'test';

    if (apiKey && !isTestEnv && typeof fetch === 'function') {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3000);
      try {
        const url =
          `https://maps.googleapis.com/maps/api/distancematrix/json` +
          `?origins=${startLat},${startLng}` +
          `&destinations=${endLat},${endLng}` +
          `&mode=driving&key=${encodeURIComponent(apiKey)}`;
        const response = await fetch(url, { signal: controller.signal });
        if (response.ok) {
          const data: any = await response.json();
          const element = data?.rows?.[0]?.elements?.[0];
          if (
            data?.status === 'OK' &&
            element?.status === 'OK' &&
            typeof element?.distance?.value === 'number'
          ) {
            return {
              distanceKm: element.distance.value / 1000,
              calculationMethod: 'GOOGLE_MAPS',
            };
          }
        }
      } catch (err: any) {
        this.logger.warn(
          `Google Distance Matrix lookup failed; falling back to Haversine: ${err?.message ?? err}`,
        );
      } finally {
        clearTimeout(timeoutId);
      }
    }

    return {
      distanceKm: this.calculateHaversineDistance(
        startLat,
        startLng,
        endLat,
        endLng,
      ),
      calculationMethod: 'ELAPSED_TIME_FALLBACK',
    };
  }

  async getActiveJourney(passengerId: string) {
    const journey = await this.prisma.journey.findFirst({
      where: {
        passengerId,
        status: 'IN_PROGRESS',
      },
      orderBy: { startTimestamp: 'desc' },
    });

    return journey ? this.formatJourneyResponse(journey) : null;
  }

  async getPassengerHistory(passengerId: string) {
    const journeys = await this.prisma.journey.findMany({
      where: { passengerId },
      orderBy: { createdAt: 'desc' },
    });

    return journeys.map((j) => this.formatJourneyResponse(j));
  }

  private formatJourneyResponse(journey: any) {
    return {
      ...journey,
      _id: journey.id,
      fareCalculated:
        journey.fareCalculated != null
          ? Number(journey.fareCalculated)
          : undefined,
      startLocation: {
        type: 'Point',
        coordinates: [journey.startLng, journey.startLat],
      },
      endLocation:
        journey.endLng != null && journey.endLat != null
          ? {
              type: 'Point',
              coordinates: [journey.endLng, journey.endLat],
            }
          : undefined,
    };
  }

  private calculateHaversineDistance(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ): number {
    const R = 6371;
    const dLat = this.deg2rad(lat2 - lat1);
    const dLon = this.deg2rad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(this.deg2rad(lat1)) *
        Math.cos(this.deg2rad(lat2)) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  private deg2rad(deg: number): number {
    return deg * (Math.PI / 180);
  }
}
