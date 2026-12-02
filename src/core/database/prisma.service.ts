import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor(configService: ConfigService) {
    const useProd = configService.get<string>('USE_PROD_DB') === 'true';
    const url = useProd
      ? configService.get<string>('DATABASE_URL_PROD') ||
        configService.get<string>('DATABASE_URL')
      : configService.get<string>('DATABASE_URL');

    super(
      url
        ? {
            datasources: {
              db: { url },
            },
          }
        : undefined,
    );

    this.logger.log(
      `🐘 Initializing PostgreSQL (Prisma): ${useProd ? 'PRODUCTION' : 'DEVELOPMENT'} database`,
    );
  }

  async onModuleInit() {
    await this.$connect();
    this.logger.log('✅ Connected to PostgreSQL successfully');
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
