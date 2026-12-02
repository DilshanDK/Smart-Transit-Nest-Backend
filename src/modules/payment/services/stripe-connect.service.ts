import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';

@Injectable()
export class StripeConnectService {
  private readonly stripe: any;
  private readonly logger = new Logger(StripeConnectService.name);

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get<string>('STRIPE_SECRET_KEY');
    if (!apiKey) {
      throw new Error(
        'STRIPE_SECRET_KEY is not defined in environment variables',
      );
    }

    this.stripe = new Stripe(apiKey, {
      apiVersion: '2023-10-16' as any, // Using an older version type trick for compatibility, or check exact SDK version
    });
  }

  async createPaymentIntent(
    amount: number,
    customerId?: string,
    currency = 'lkr',
    metadata: Record<string, any> = {},
    stripeCustomerId?: string | null,
  ) {
    try {
      const paymentIntent = await this.stripe.paymentIntents.create({
        amount: Math.round(amount * 100), // Convert to cents (or lowest denomination)
        currency: (currency || 'lkr').toLowerCase(),
        ...(stripeCustomerId ? { customer: stripeCustomerId } : {}),
        automatic_payment_methods: {
          enabled: true,
        },
        metadata: {
          ...metadata,
          passengerId: customerId || '', // Always preserve authoritative passenger ID
        },
      });

      return {
        clientSecret: paymentIntent.client_secret,
        id: paymentIntent.id,
      };
    } catch (error) {
      this.logger.error('Failed to create PaymentIntent', error);
      throw new InternalServerErrorException('Failed to initialize payment');
    }
  }

  async createCustomer(email: string, name: string, passengerId: string): Promise<string> {
    const customer = await this.stripe.customers.create({
      email,
      name,
      metadata: { passengerId },
    });
    return customer.id as string;
  }

  async createExpressAccount(email: string, companyName: string, companyId: string): Promise<string> {
    const account = await this.stripe.accounts.create({
      type: 'express',
      email,
      business_profile: { name: companyName },
      metadata: { companyId },
    });
    return account.id as string;
  }

  async createAccountLink(accountId: string, refreshUrl: string, returnUrl: string): Promise<string> {
    const link = await this.stripe.accountLinks.create({
      account: accountId,
      refresh_url: refreshUrl,
      return_url: returnUrl,
      type: 'account_onboarding',
    });
    return link.url as string;
  }

  constructWebhookEvent(rawBody: Buffer, signature: string): any {
    const webhookSecret = this.configService.get<string>(
      'STRIPE_WEBHOOK_SECRET',
    );
    if (!webhookSecret) {
      this.logger.warn(
        'STRIPE_WEBHOOK_SECRET not set. Cannot verify webhook signature safely.',
      );
      throw new Error('Webhook secret is not configured.');
    }

    try {
      return this.stripe.webhooks.constructEvent(
        rawBody,
        signature,
        webhookSecret,
      );
    } catch (err) {
      this.logger.error(
        `Webhook signature verification failed: ${err.message}`,
      );
      throw err;
    }
  }

  async createTransfer(
    amount: number,
    stripeConnectAccountId: string,
    description?: string,
    options?: any,
  ) {
    try {
      const transfer = await this.stripe.transfers.create(
        {
          amount: Math.round(amount * 100), // Convert LKR to cents
          currency: 'lkr',
          destination: stripeConnectAccountId,
          description: description || 'Daily passenger fare payout',
        },
        options,
      );
      return transfer;
    } catch (error) {
      this.logger.error(
        `Failed to create Stripe transfer to ${stripeConnectAccountId}`,
        error,
      );
      throw new InternalServerErrorException(
        `Failed to execute payout transfer: ${error.message}`,
      );
    }
  }
}
