import { Test, TestingModule } from '@nestjs/testing';
import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { PayHereService } from './payhere.service';

describe('PayHereService', () => {
  let service: PayHereService;
  let configValues: Record<string, string>;

  beforeEach(async () => {
    configValues = {
      PAYHERE_MERCHANT_ID: '1228000',
      PAYHERE_MERCHANT_WEB_SECRET: 'test-merchant-secret',
      PAYHERE_MERCHANT_APP_SECRET: 'test-app-secret',
      PAYHERE_SANDBOX: 'true',
      PAYHERE_NOTIFY_URL:
        'https://api.smart.transit.dilshandk.dev/webhooks/payhere',
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PayHereService,
        {
          provide: ConfigService,
          useValue: { get: (key: string) => configValues[key] },
        },
      ],
    }).compile();

    service = module.get<PayHereService>(PayHereService);
  });

  it('builds checkout payload with valid uppercase MD5 hash and omits merchant secret', () => {
    const payload = service.buildCheckoutPayload({
      orderId: 'STPH-ORDER001',
      amount: 1000,
      currency: 'LKR',
      passenger: { fullName: 'John Passenger', email: 'john@example.com' },
    });

    const hashedSecret = createHash('md5')
      .update('test-merchant-secret')
      .digest('hex')
      .toUpperCase();
    const expectedHash = createHash('md5')
      .update(`1228000STPH-ORDER0011000.00LKR${hashedSecret}`)
      .digest('hex')
      .toUpperCase();

    expect(payload.sandbox).toBe(true);
    expect(payload.merchant_id).toBe('1228000');
    expect(payload.amount).toBe('1000.00');
    expect(payload.hash).toBe(expectedHash);
    expect(JSON.stringify(payload)).not.toContain('test-merchant-secret');
  });

  it('throws ServiceUnavailableException when PayHere credentials are missing', () => {
    configValues = {};
    expect(() =>
      service.buildCheckoutPayload({
        orderId: 'STPH-1',
        amount: 500,
        passenger: { fullName: 'John', email: 'john@example.com' },
      }),
    ).toThrow(ServiceUnavailableException);
  });

  it('verifies valid webhook md5sig and rejects tampered signature', () => {
    const hashedSecret = createHash('md5')
      .update('test-merchant-secret')
      .digest('hex')
      .toUpperCase();
    const validSig = createHash('md5')
      .update(`1228000STPH-ORDER0011000.00LKR2${hashedSecret}`)
      .digest('hex')
      .toUpperCase();

    expect(() =>
      service.verifyWebhookSignature({
        merchant_id: '1228000',
        order_id: 'STPH-ORDER001',
        payhere_amount: '1000.00',
        payhere_currency: 'LKR',
        status_code: '2',
        md5sig: validSig,
      }),
    ).not.toThrow();

    expect(() =>
      service.verifyWebhookSignature({
        merchant_id: '1228000',
        order_id: 'STPH-ORDER001',
        payhere_amount: '1000.00',
        payhere_currency: 'LKR',
        status_code: '2',
        md5sig: '00000000000000000000000000000000',
      }),
    ).toThrow(UnauthorizedException);
  });

  it('uses PAYHERE_MERCHANT_APP_SECRET for APP checkout hash and verifies app webhooks', () => {
    const payload = service.buildCheckoutPayload({
      orderId: 'STPH-APP01',
      amount: 500,
      currency: 'LKR',
      platform: 'APP',
      passenger: { fullName: 'John Passenger', email: 'john@example.com' },
    });

    const hashedAppSecret = createHash('md5')
      .update('test-app-secret')
      .digest('hex')
      .toUpperCase();
    const expectedAppHash = createHash('md5')
      .update(`1228000STPH-APP01500.00LKR${hashedAppSecret}`)
      .digest('hex')
      .toUpperCase();
    const appWebhookSig = createHash('md5')
      .update(`1228000STPH-APP01500.00LKR2${hashedAppSecret}`)
      .digest('hex')
      .toUpperCase();

    expect(payload.hash).toBe(expectedAppHash);
    expect(() =>
      service.verifyWebhookSignature({
        merchant_id: '1228000',
        order_id: 'STPH-APP01',
        payhere_amount: '500.00',
        payhere_currency: 'LKR',
        status_code: '2',
        md5sig: appWebhookSig,
      }),
    ).not.toThrow();
  });
});
