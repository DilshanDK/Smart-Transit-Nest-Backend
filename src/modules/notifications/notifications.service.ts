import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as admin from 'firebase-admin';
import { PrismaService } from '../../core/database/prisma.service';
import { getFirebaseAdminApp } from '../../core/utils/firebase-admin';

export interface NotificationPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
}

export interface NotificationResult {
  delivered: boolean;
  messageId?: string;
  reason?: string;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private messaging?: admin.messaging.Messaging;

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  async notifyPassenger(
    passengerId: string,
    payload: NotificationPayload,
  ): Promise<NotificationResult> {
    const passenger = await this.prisma.passenger.findUnique({
      where: { id: passengerId },
      select: { fcmToken: true },
    });
    if (!passenger?.fcmToken) {
      this.logger.warn(`Passenger ${passengerId} has no FCM token`);
      return { delivered: false, reason: 'missing_token' };
    }

    return this.sendToToken(passenger.fcmToken, payload);
  }

  async notifyDriver(
    driverId: string,
    payload: NotificationPayload,
  ): Promise<NotificationResult> {
    const driver = await this.prisma.driver.findUnique({
      where: { id: driverId },
      select: { fcmToken: true },
    });
    if (!driver?.fcmToken) {
      this.logger.warn(`Driver ${driverId} has no FCM token`);
      return { delivered: false, reason: 'missing_token' };
    }

    return this.sendToToken(driver.fcmToken, payload);
  }

  private async sendToToken(
    token: string,
    payload: NotificationPayload,
  ): Promise<NotificationResult> {
    try {
      const messageId = await this.getMessaging().send({
        token,
        notification: {
          title: payload.title,
          body: payload.body,
        },
        data: payload.data,
      });

      return { delivered: true, messageId };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'FCM send failed';
      this.logger.warn(`FCM send failed: ${reason}`);
      return { delivered: false, reason };
    }
  }

  private getMessaging(): admin.messaging.Messaging {
    if (this.messaging) {
      return this.messaging;
    }

    const app = getFirebaseAdminApp(this.configService);
    this.messaging = app.messaging();
    return this.messaging;
  }
}
