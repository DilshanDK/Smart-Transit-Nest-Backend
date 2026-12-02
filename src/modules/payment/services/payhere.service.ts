import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID, timingSafeEqual } from 'crypto';

export interface PayHereWebhookPayload {
  merchant_id?: string;
  order_id?: string;
  payhere_amount?: string;
  payhere_currency?: string;
  status_code?: string;
  md5sig?: string;
  payment_id?: string;
  method?: string;
  status_message?: string;
}

@Injectable()
export class PayHereService {
  private readonly logger = new Logger(PayHereService.name);

  constructor(private readonly configService: ConfigService) {
    if (!this.isConfigured()) {
      this.logger.warn(
        'PAYHERE_MERCHANT_ID or PAYHERE_MERCHANT_WEB_SECRET/PAYHERE_MERCHANT_APP_SECRET not set. PayHere checkout is disabled until configured.',
      );
    }
  }

  isConfigured(): boolean {
    const merchantId = this.configService.get<string>('PAYHERE_MERCHANT_ID');
    const webSecret = this.configService.get<string>(
      'PAYHERE_MERCHANT_WEB_SECRET',
    );
    const appSecret = this.configService.get<string>(
      'PAYHERE_MERCHANT_APP_SECRET',
    );
    return Boolean(
      merchantId?.trim() && (webSecret?.trim() || appSecret?.trim()),
    );
  }

  private getCredentials(): {
    merchantId: string;
    webSecret: string;
    appSecret?: string;
  } {
    const merchantId = this.configService
      .get<string>('PAYHERE_MERCHANT_ID')
      ?.trim();
    const webSecret = this.configService
      .get<string>('PAYHERE_MERCHANT_WEB_SECRET')
      ?.trim();
    const appSecret = this.configService
      .get<string>('PAYHERE_MERCHANT_APP_SECRET')
      ?.trim();

    if (!merchantId || (!webSecret && !appSecret)) {
      throw new ServiceUnavailableException(
        'PayHere gateway credentials are not configured on the server',
      );
    }

    return {
      merchantId,
      webSecret: webSecret || appSecret!,
      appSecret: appSecret || undefined,
    };
  }

  private getSecretsList(): string[] {
    const { webSecret, appSecret } = this.getCredentials();
    return Array.from(
      new Set([webSecret, appSecret].filter(Boolean) as string[]),
    );
  }

  private md5Upper(input: string): string {
    return createHash('md5').update(input).digest('hex').toUpperCase();
  }

  generateOrderId(): string {
    return `STPH-${randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
  }

  generateCheckoutHash(
    merchantId: string,
    orderId: string,
    amountFormatted: string,
    currency: string,
    merchantSecret: string,
  ): string {
    const hashedSecret = this.md5Upper(merchantSecret);
    return this.md5Upper(
      `${merchantId}${orderId}${amountFormatted}${currency}${hashedSecret}`,
    );
  }

  buildCheckoutPayload(params: {
    orderId: string;
    amount: number;
    currency?: string;
    platform?: 'WEB' | 'APP';
    passenger: { fullName: string; email: string };
  }) {
    const { merchantId, webSecret, appSecret } = this.getCredentials();
    const activeSecret =
      params.platform === 'APP' && appSecret ? appSecret : webSecret;
    const currency = (params.currency || 'LKR').toUpperCase();
    const amountFormatted = params.amount.toFixed(2);
    const hash = this.generateCheckoutHash(
      merchantId,
      params.orderId,
      amountFormatted,
      currency,
      activeSecret,
    );

    const nameParts = (params.passenger.fullName || 'Transit Passenger')
      .trim()
      .split(/\s+/);
    const firstName = nameParts[0] || 'Transit';
    const lastName = nameParts.slice(1).join(' ') || 'Passenger';
    const isSandbox =
      this.configService.get<string>('PAYHERE_SANDBOX') !== 'false';

    return {
      sandbox: isSandbox,
      merchant_id: merchantId,
      return_url:
        this.configService.get<string>('PAYHERE_RETURN_URL') ||
        'http://localhost:4001/passenger/dashboard/wallet?gateway=payhere&status=completed',
      cancel_url:
        this.configService.get<string>('PAYHERE_CANCEL_URL') ||
        'http://localhost:4001/passenger/dashboard/wallet?gateway=payhere&status=cancelled',
      notify_url:
        this.configService.get<string>('PAYHERE_NOTIFY_URL') ||
        'http://localhost:4000/webhooks/payhere',
      order_id: params.orderId,
      items: 'Smart Transit Wallet Top-Up',
      currency,
      amount: amountFormatted,
      first_name: firstName,
      last_name: lastName,
      email: params.passenger.email,
      phone: '0770000000',
      address: 'Colombo Transit Network',
      city: 'Colombo',
      country: 'Sri Lanka',
      hash,
    };
  }

  verifyWebhookSignature(payload: PayHereWebhookPayload): void {
    const { merchantId } = this.getCredentials();
    const secrets = this.getSecretsList();

    const {
      merchant_id,
      order_id,
      payhere_amount,
      payhere_currency,
      status_code,
      md5sig,
    } = payload;

    if (
      !merchant_id ||
      !order_id ||
      !payhere_amount ||
      !payhere_currency ||
      !status_code ||
      !md5sig
    ) {
      throw new UnauthorizedException('Incomplete PayHere webhook payload');
    }

    if (merchant_id !== merchantId) {
      throw new UnauthorizedException('Invalid PayHere merchant ID');
    }

    const incomingBuf = Buffer.from(String(md5sig).toUpperCase(), 'utf8');
    const isValid = secrets.some((secret) => {
      const hashedSecret = this.md5Upper(secret);
      const expectedSig = this.md5Upper(
        `${merchant_id}${order_id}${payhere_amount}${payhere_currency}${status_code}${hashedSecret}`,
      );
      const expectedBuf = Buffer.from(expectedSig, 'utf8');
      return (
        incomingBuf.length === expectedBuf.length &&
        timingSafeEqual(incomingBuf, expectedBuf)
      );
    });

    if (!isValid) {
      throw new UnauthorizedException('Invalid PayHere md5sig signature');
    }
  }
}
