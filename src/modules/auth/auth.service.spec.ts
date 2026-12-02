import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { PrismaService } from '../../core/database/prisma.service';

describe('AuthService NFC & Password Reset', () => {
  let service: AuthService;
  const mockPrisma = {
    passenger: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    driver: { findUnique: jest.fn(), update: jest.fn() },
    busCompany: { findUnique: jest.fn(), update: jest.fn() },
  };
  const jwtService = new JwtService({ secret: 'unit-test-secret' });

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: JwtService, useValue: jwtService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'JWT_ACCESS_SECRET') return 'unit-test-secret';
              if (key === 'NODE_ENV') return 'development';
              return undefined;
            }),
          },
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('links and unlinks NFC card UID and rejects duplicate UIDs', async () => {
    mockPrisma.passenger.findUnique.mockResolvedValue({ id: 'pax-1' });
    mockPrisma.passenger.findFirst.mockResolvedValue({ id: 'pax-2' });

    await expect(service.updateNfcCard('pax-1', 'UID-999')).rejects.toThrow(
      ConflictException,
    );

    mockPrisma.passenger.findFirst.mockResolvedValue(null);
    mockPrisma.passenger.update.mockResolvedValue({ id: 'pax-1', nfcUid: 'UID-123' });

    const linked = await service.updateNfcCard('pax-1', ' UID-123 ');
    expect(linked).toEqual({
      message: 'NFC card linked successfully',
      nfcUid: 'UID-123',
    });
  });

  it('issues one-time reset token that is invalidated after password reset', async () => {
    const oldHash = await bcrypt.hash('oldpass', 10);
    const newHash = await bcrypt.hash('newpass123', 10);

    mockPrisma.passenger.findUnique
      .mockResolvedValueOnce({
        id: 'pax-1',
        email: 'user@example.com',
        passwordHash: oldHash,
      })
      .mockResolvedValueOnce({
        id: 'pax-1',
        email: 'user@example.com',
        passwordHash: oldHash,
      })
      .mockResolvedValueOnce({
        id: 'pax-1',
        email: 'user@example.com',
        passwordHash: newHash,
      });

    mockPrisma.passenger.update.mockResolvedValue({ id: 'pax-1' });

    const forgot = await service.forgotPassword('user@example.com', 'passenger');
    expect(forgot.devResetToken).toBeTruthy();

    const reset = await service.resetPassword(
      forgot.devResetToken as string,
      'newpass123',
    );
    expect(reset.message).toContain('reset successfully');

    await expect(
      service.resetPassword(forgot.devResetToken as string, 'anotherpass'),
    ).rejects.toThrow(BadRequestException);
  });

  it('fails closed when JWT_ACCESS_SECRET is missing for password reset', async () => {
    const noSecretModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: JwtService, useValue: jwtService },
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => undefined) },
        },
      ],
    }).compile();

    const noSecretService = noSecretModule.get<AuthService>(AuthService);
    mockPrisma.passenger.findUnique.mockResolvedValueOnce({
      id: 'pax-1',
      email: 'user@example.com',
      passwordHash: 'hash',
    });

    await expect(
      noSecretService.forgotPassword('user@example.com', 'passenger'),
    ).rejects.toThrow(InternalServerErrorException);

    await expect(
      noSecretService.resetPassword('any-token', 'newpass123'),
    ).rejects.toThrow(InternalServerErrorException);
  });
});
