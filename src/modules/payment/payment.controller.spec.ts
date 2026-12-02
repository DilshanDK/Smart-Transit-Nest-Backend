import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentController } from './payment.controller';
import { StripeConnectService } from './services/stripe-connect.service';
import { WalletLedgerService } from './services/wallet-ledger.service';
import { PaymentService } from './payment.service';

describe('PaymentController', () => {
  let controller: PaymentController;
  let configValues: Record<string, string>;

  const mockStripeConnectService = {
    createPaymentIntent: jest.fn(),
    constructWebhookEvent: jest.fn(),
  };

  const mockWalletLedgerService = {
    deductFare: jest.fn(),
    creditFromTopUp: jest.fn(),
    getPassengerTransactions: jest.fn(),
  };

  const mockPaymentService = {
    getPassengerTransactions: jest.fn(),
    createPaymentIntent: jest.fn(),
    initPayHereCheckout: jest.fn(),
    handlePayHereWebhook: jest.fn(),
  };

  beforeEach(async () => {
    configValues = { NODE_ENV: 'development' };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PaymentController],
      providers: [
        { provide: StripeConnectService, useValue: mockStripeConnectService },
        { provide: WalletLedgerService, useValue: mockWalletLedgerService },
        { provide: PaymentService, useValue: mockPaymentService },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => configValues[key] },
        },
      ],
    }).compile();

    controller = module.get<PaymentController>(PaymentController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('blocks sandboxCredit in production', async () => {
    configValues.NODE_ENV = 'production';
    await expect(
      controller.sandboxCredit({ amount: 500 }, { user: { userId: 'pax-1' } }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows sandboxCredit in non-production and credits wallet', async () => {
    const res = await controller.sandboxCredit(
      { amount: 500 },
      { user: { userId: 'pax-1' } },
    );
    expect(res).toEqual({ success: true, amount: 500 });
    expect(mockWalletLedgerService.creditFromTopUp).toHaveBeenCalledWith(
      'pax-1',
      500,
      expect.stringMatching(/^sandbox_/),
    );
  });
});
