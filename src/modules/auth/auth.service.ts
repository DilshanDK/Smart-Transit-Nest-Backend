import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
  InternalServerErrorException,
  OnModuleInit,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { OAuth2Client } from 'google-auth-library';
import { PrismaService } from '../../core/database/prisma.service';
import { getFirebaseAdminApp } from '../../core/utils/firebase-admin';
import { generateShortId } from '../../core/utils/id-generator';
import {
  RegisterPassengerDto,
  LoginPassengerDto,
  LoginDriverDto,
  RefreshTokenDto,
  RegisterCompanyDto,
  LoginCompanyDto,
} from './dto';
import { JwtPayload } from './strategies/jwt.strategy';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class AuthService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  async onModuleInit() {
    if (process.env.SEED_DEMO_ACCOUNTS === 'true') {
      await this.seedDemoAccounts();
    }
  }

  private async seedDemoAccounts() {
    const passwordHash = await bcrypt.hash('password123', 12);

    const passengerEmail = 'passenger@test.com';
    const existingPassenger = await this.prisma.passenger.findUnique({
      where: { email: passengerEmail },
    });
    if (!existingPassenger) {
      await this.prisma.passenger.create({
        data: {
          passengerId: `PA-${generateShortId(6)}`,
          email: passengerEmail,
          fullName: 'Test Passenger',
          passwordHash,
          walletBalance: 1000.0,
        },
      });
    }

    const companyEmail = 'company@test.com';
    let company = await this.prisma.busCompany.findUnique({
      where: { email: companyEmail },
    });
    if (!company) {
      company = await this.prisma.busCompany.create({
        data: {
          companyId: `CO-${generateShortId(6)}`,
          companyName: 'Express Transit Ltd',
          email: companyEmail,
          passwordHash,
          isOnboarded: true,
        },
      });
    }

    const driverEmail = 'driver@test.com';
    const existingDriver = await this.prisma.driver.findUnique({
      where: { email: driverEmail },
    });
    if (!existingDriver) {
      await this.prisma.driver.create({
        data: {
          driverId: `DR-${generateShortId(6)}`,
          fullName: 'David Driver',
          email: driverEmail,
          passwordHash,
          companyId: company.id,
          licenseNumber: 'DL-998822A',
          isOnShift: false,
          currentBusRegistration: 'WP-GA-9021',
          assignedRouteId: '593',
        },
      });
    }

    const adminEmail = 'admin@test.com';
    const existingAdmin = await this.prisma.admin.findUnique({
      where: { email: adminEmail },
    });
    if (!existingAdmin) {
      await this.prisma.admin.create({
        data: {
          adminId: 'AD-TEST01',
          fullName: 'Platform Super Admin',
          email: adminEmail,
          passwordHash,
        },
      });
    }
  }

  async loginAdmin(dto: LoginPassengerDto) {
    const email = dto.email.toLowerCase();
    const admin = await this.prisma.admin.findUnique({ where: { email } });
    if (!admin || !(await bcrypt.compare(dto.password, admin.passwordHash))) {
      throw new UnauthorizedException('Invalid admin credentials');
    }
    const tokens = await this.generateTokens(admin.id, 'admin');
    await this.updateRefreshTokenHash(admin.id, tokens.refreshToken, 'admin');
    return this.formatLoginResponse(admin, tokens, 'admin');
  }

  async login(dto: LoginPassengerDto) {
    const email = dto.email.toLowerCase();

    const admin = await this.prisma.admin.findUnique({ where: { email } });
    if (admin && (await bcrypt.compare(dto.password, admin.passwordHash))) {
      const tokens = await this.generateTokens(admin.id, 'admin');
      await this.updateRefreshTokenHash(admin.id, tokens.refreshToken, 'admin');
      return this.formatLoginResponse(admin, tokens, 'admin');
    }

    const company = await this.prisma.busCompany.findUnique({
      where: { email },
    });
    if (company && (await bcrypt.compare(dto.password, company.passwordHash))) {
      const tokens = await this.generateTokens(company.id, 'company');
      await this.updateRefreshTokenHash(
        company.id,
        tokens.refreshToken,
        'company',
      );
      return this.formatLoginResponse(company, tokens, 'company');
    }

    const passenger = await this.prisma.passenger.findUnique({
      where: { email },
    });
    if (
      passenger &&
      (await bcrypt.compare(dto.password, passenger.passwordHash))
    ) {
      const tokens = await this.generateTokens(passenger.id, 'passenger');
      await this.updateRefreshTokenHash(
        passenger.id,
        tokens.refreshToken,
        'passenger',
      );
      return this.formatLoginResponse(passenger, tokens, 'passenger');
    }

    const driver = await this.prisma.driver.findUnique({ where: { email } });
    if (driver && (await bcrypt.compare(dto.password, driver.passwordHash))) {
      const tokens = await this.generateTokens(driver.id, 'driver');
      await this.updateRefreshTokenHash(
        driver.id,
        tokens.refreshToken,
        'driver',
      );
      return this.formatLoginResponse(driver, tokens, 'driver');
    }

    throw new UnauthorizedException('Invalid email or password');
  }

  private async verifyAnyGoogleIdToken(
    idToken: string,
  ): Promise<{ email: string; name?: string; uid: string }> {
    try {
      const app = getFirebaseAdminApp(this.configService);
      const decoded = await app.auth().verifyIdToken(idToken);
      if (decoded.email) {
        return { email: decoded.email, name: decoded.name, uid: decoded.uid };
      }
    } catch {
      // Fallback to google-auth-library
    }

    try {
      const oauthClient = new OAuth2Client();
      const ticket = await oauthClient.verifyIdToken({ idToken });
      const payload = ticket.getPayload();
      if (payload && payload.email) {
        return {
          email: payload.email,
          name:
            payload.name || payload.given_name || payload.email.split('@')[0],
          uid: payload.sub,
        };
      }
    } catch {
      // Invalid token
    }

    throw new UnauthorizedException('Invalid Google token');
  }

  async googleLogin(idToken: string, role: 'passenger' | 'driver' | 'company') {
    const { email, name, uid } = await this.verifyAnyGoogleIdToken(idToken);
    const normalizedEmail = email.toLowerCase();

    if (role === 'passenger') {
      let passenger = await this.prisma.passenger.findUnique({
        where: { email: normalizedEmail },
      });
      if (passenger) {
        passenger = await this.prisma.passenger.update({
          where: { id: passenger.id },
          data: { googleId: uid },
        });
      } else {
        const passwordHash = await bcrypt.hash(
          Math.random().toString(36).slice(-10),
          12,
        );
        passenger = await this.prisma.passenger.create({
          data: {
            passengerId: `PA-${generateShortId(6)}`,
            email: normalizedEmail,
            passwordHash,
            googleId: uid,
            fullName: name || 'Google Passenger',
          },
        });
      }
      const tokens = await this.generateTokens(passenger.id, 'passenger');
      await this.updateRefreshTokenHash(
        passenger.id,
        tokens.refreshToken,
        'passenger',
      );
      return this.formatLoginResponse(passenger, tokens, 'passenger');
    }

    if (role === 'driver') {
      const existingDriver = await this.prisma.driver.findUnique({
        where: { email: normalizedEmail },
      });
      if (!existingDriver) {
        throw new UnauthorizedException(
          'No registered driver account found for this email. Please contact your bus company administrator.',
        );
      }
      const driver = await this.prisma.driver.update({
        where: { id: existingDriver.id },
        data: { googleId: uid },
      });
      const tokens = await this.generateTokens(driver.id, 'driver');
      await this.updateRefreshTokenHash(
        driver.id,
        tokens.refreshToken,
        'driver',
      );
      return this.formatLoginResponse(driver, tokens, 'driver');
    }

    const existingCompany = await this.prisma.busCompany.findUnique({
      where: { email: normalizedEmail },
    });
    if (!existingCompany) {
      throw new UnauthorizedException(
        'No registered company account found for this email. Please register your company first.',
      );
    }
    const company = await this.prisma.busCompany.update({
      where: { id: existingCompany.id },
      data: { googleId: uid },
    });
    const tokens = await this.generateTokens(company.id, 'company');
    await this.updateRefreshTokenHash(
      company.id,
      tokens.refreshToken,
      'company',
    );
    return this.formatLoginResponse(company, tokens, 'company');
  }

  async googleLoginUnified(idToken: string) {
    const { email, uid } = await this.verifyAnyGoogleIdToken(idToken);
    if (!email) {
      throw new UnauthorizedException('Google account has no email');
    }

    const searchEmail = email.toLowerCase();

    const existingCompany = await this.prisma.busCompany.findUnique({
      where: { email: searchEmail },
    });
    if (existingCompany) {
      const company = await this.prisma.busCompany.update({
        where: { id: existingCompany.id },
        data: { googleId: uid },
      });
      const tokens = await this.generateTokens(company.id, 'company');
      await this.updateRefreshTokenHash(
        company.id,
        tokens.refreshToken,
        'company',
      );
      return this.formatLoginResponse(company, tokens, 'company');
    }

    const existingPassenger = await this.prisma.passenger.findUnique({
      where: { email: searchEmail },
    });
    if (existingPassenger) {
      const passenger = await this.prisma.passenger.update({
        where: { id: existingPassenger.id },
        data: { googleId: uid },
      });
      const tokens = await this.generateTokens(passenger.id, 'passenger');
      await this.updateRefreshTokenHash(
        passenger.id,
        tokens.refreshToken,
        'passenger',
      );
      return this.formatLoginResponse(passenger, tokens, 'passenger');
    }

    const existingDriver = await this.prisma.driver.findUnique({
      where: { email: searchEmail },
    });
    if (existingDriver) {
      const driver = await this.prisma.driver.update({
        where: { id: existingDriver.id },
        data: { googleId: uid },
      });
      const tokens = await this.generateTokens(driver.id, 'driver');
      await this.updateRefreshTokenHash(
        driver.id,
        tokens.refreshToken,
        'driver',
      );
      return this.formatLoginResponse(driver, tokens, 'driver');
    }

    throw new UnauthorizedException(
      'Account not found. Please register first.',
    );
  }

  private formatLoginResponse(
    user: any,
    tokens: { accessToken: string; refreshToken: string },
    role: string,
  ) {
    const userResponse: Record<string, any> = {
      id: user.id,
      _id: user.id,
      email: user.email,
    };

    if (role === 'passenger') {
      userResponse.passengerId = user.passengerId;
      userResponse.fullName = user.fullName;
      userResponse.walletBalance = Number(user.walletBalance ?? 0);
      userResponse.nfcUid = user.nfcUid ?? null;
    } else if (role === 'driver') {
      userResponse.driverId = user.driverId;
      userResponse.fullName = user.fullName;
      userResponse.isOnShift = user.isOnShift;
      userResponse.currentBusRegistration = user.currentBusRegistration;
      userResponse.assignedRouteId = user.assignedRouteId;
    } else if (role === 'company') {
      userResponse.companyId = user.companyId;
      userResponse.companyName = user.companyName;
      userResponse.isOnboarded = user.isOnboarded;
      userResponse.pendingLedgerBalance = Number(
        user.pendingLedgerBalance ?? 0,
      );
    } else if (role === 'admin') {
      userResponse.adminId = user.adminId;
      userResponse.fullName = user.fullName;
    }

    return {
      role,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: userResponse,
    };
  }

  async registerPassenger(dto: RegisterPassengerDto) {
    const email = dto.email.toLowerCase();
    const existing = await this.prisma.passenger.findUnique({
      where: { email },
    });
    if (existing) {
      throw new ConflictException('A passenger with this email already exists');
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);
    const passenger = await this.prisma.passenger.create({
      data: {
        passengerId: `PA-${generateShortId(6)}`,
        email,
        fullName: dto.fullName,
        passwordHash,
      },
    });

    const tokens = await this.generateTokens(passenger.id, 'passenger');
    await this.updateRefreshTokenHash(
      passenger.id,
      tokens.refreshToken,
      'passenger',
    );

    return {
      message: 'Passenger registered successfully',
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: {
        id: passenger.id,
        _id: passenger.id,
        passengerId: passenger.passengerId,
        email: passenger.email,
        fullName: passenger.fullName,
        walletBalance: 0,
      },
    };
  }

  async loginPassenger(dto: LoginPassengerDto) {
    const passenger = await this.prisma.passenger.findUnique({
      where: { email: dto.email.toLowerCase() },
    });
    if (!passenger) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const isPasswordValid = await bcrypt.compare(
      dto.password,
      passenger.passwordHash,
    );
    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const tokens = await this.generateTokens(passenger.id, 'passenger');
    await this.updateRefreshTokenHash(
      passenger.id,
      tokens.refreshToken,
      'passenger',
    );

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: {
        id: passenger.id,
        _id: passenger.id,
        passengerId: passenger.passengerId,
        email: passenger.email,
        fullName: passenger.fullName,
        walletBalance: Number(passenger.walletBalance ?? 0),
      },
    };
  }

  async registerCompany(dto: RegisterCompanyDto) {
    const email = dto.email.toLowerCase();
    const existing = await this.prisma.busCompany.findUnique({
      where: { email },
    });
    if (existing) {
      throw new ConflictException(
        'A bus company with this email already exists',
      );
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);
    const company = await this.prisma.busCompany.create({
      data: {
        companyId: `CO-${generateShortId(6)}`,
        companyName: dto.companyName,
        email,
        passwordHash,
      },
    });

    const tokens = await this.generateTokens(company.id, 'company');
    await this.updateRefreshTokenHash(
      company.id,
      tokens.refreshToken,
      'company',
    );

    return {
      message: 'Bus company registered successfully',
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: {
        id: company.id,
        _id: company.id,
        companyId: company.companyId,
        email: company.email,
        companyName: company.companyName,
        isOnboarded: company.isOnboarded,
      },
    };
  }

  async loginCompany(dto: LoginCompanyDto) {
    const company = await this.prisma.busCompany.findUnique({
      where: { email: dto.email.toLowerCase() },
    });
    if (!company) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const isPasswordValid = await bcrypt.compare(
      dto.password,
      company.passwordHash,
    );
    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const tokens = await this.generateTokens(company.id, 'company');
    await this.updateRefreshTokenHash(
      company.id,
      tokens.refreshToken,
      'company',
    );

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: {
        id: company.id,
        _id: company.id,
        companyId: company.companyId,
        email: company.email,
        companyName: company.companyName,
        isOnboarded: company.isOnboarded,
      },
    };
  }

  async verifyDriver(dto: LoginDriverDto) {
    const input = (dto.loginInput || dto.driverId || '').trim();
    if (!input) {
      throw new UnauthorizedException('Driver ID or Email is required');
    }

    let driver = UUID_REGEX.test(input)
      ? await this.prisma.driver.findUnique({ where: { id: input } })
      : null;

    if (!driver) {
      driver = await this.prisma.driver.findFirst({
        where: {
          OR: [
            { driverId: input.toUpperCase() },
            { email: input.toLowerCase() },
            { licenseNumber: input },
          ],
        },
      });
    }

    if (!driver) {
      throw new NotFoundException(
        'Driver not found. Please verify your Driver ID or Email.',
      );
    }

    if (dto.password) {
      const isPasswordValid = await bcrypt.compare(
        dto.password,
        driver.passwordHash,
      );
      if (!isPasswordValid) {
        throw new UnauthorizedException('Invalid Driver ID/Email or Password');
      }
    }

    if (dto.busRegistration) {
      driver = await this.prisma.driver.update({
        where: { id: driver.id },
        data: { currentBusRegistration: dto.busRegistration },
      });
    }

    const tokens = await this.generateTokens(driver.id, 'driver');
    await this.updateRefreshTokenHash(driver.id, tokens.refreshToken, 'driver');

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: {
        id: driver.id,
        _id: driver.id,
        driverId: driver.driverId,
        email: driver.email,
        fullName: driver.fullName,
        isOnShift: driver.isOnShift,
        currentBusRegistration: driver.currentBusRegistration,
        assignedRouteId: driver.assignedRouteId,
      },
    };
  }

  async refreshTokens(userId: string, role: string, dto: RefreshTokenDto) {
    const user = await this.findUserByIdAndRole(userId, role);

    if (!user || !user.refreshTokenHash) {
      throw new ForbiddenException('Access denied');
    }

    const isRefreshTokenValid = await bcrypt.compare(
      dto.refreshToken,
      user.refreshTokenHash,
    );
    if (!isRefreshTokenValid) {
      throw new ForbiddenException('Access denied');
    }

    const tokens = await this.generateTokens(
      userId,
      role as JwtPayload['role'],
    );
    await this.updateRefreshTokenHash(userId, tokens.refreshToken, role);

    return tokens;
  }

  async logout(userId: string, role: string) {
    if (role === 'passenger') {
      await this.prisma.passenger.update({
        where: { id: userId },
        data: { refreshTokenHash: null },
      });
    } else if (role === 'company') {
      await this.prisma.busCompany.update({
        where: { id: userId },
        data: { refreshTokenHash: null },
      });
    } else if (role === 'driver') {
      await this.prisma.driver.update({
        where: { id: userId },
        data: {
          refreshTokenHash: null,
          isOnShift: false,
          currentBusRegistration: null,
        },
      });
    } else if (role === 'admin') {
      await this.prisma.admin.update({
        where: { id: userId },
        data: { refreshTokenHash: null },
      });
    } else {
      throw new ForbiddenException('Invalid role');
    }

    return { message: 'Logged out successfully' };
  }

  async getMe(userId: string, role: string) {
    const user = await this.findUserByIdAndRole(userId, role);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const sanitized = this.stripSensitiveFields(user);

    if (role === 'passenger' && sanitized.walletBalance !== undefined) {
      sanitized.walletBalance = Number(sanitized.walletBalance);
    } else if (
      role === 'company' &&
      sanitized.pendingLedgerBalance !== undefined
    ) {
      sanitized.pendingLedgerBalance = Number(sanitized.pendingLedgerBalance);
    }

    return { role, user: sanitized };
  }

  async updateFcmToken(userId: string, role: string, token: string) {
    if (role === 'passenger') {
      await this.prisma.passenger.update({
        where: { id: userId },
        data: { fcmToken: token },
      });
    } else if (role === 'driver') {
      await this.prisma.driver.update({
        where: { id: userId },
        data: { fcmToken: token },
      });
    } else {
      throw new ForbiddenException('Invalid role for FCM token update');
    }

    return { message: 'FCM token updated' };
  }

  async updateProfile(
    userId: string,
    role: string,
    dto: {
      fullName?: string;
      email?: string;
      currentPassword?: string;
      newPassword?: string;
    },
  ) {
    const user = await this.findUserByIdAndRole(userId, role);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const updates: Record<string, any> = {};

    if (dto.fullName) {
      if (role === 'company') {
        updates.companyName = dto.fullName;
      } else {
        updates.fullName = dto.fullName;
      }
    }

    if (dto.email && dto.email.toLowerCase() !== user.email) {
      const existing = await this.findUserByEmailAndRole(
        dto.email.toLowerCase(),
        role,
      );
      if (existing) {
        throw new ConflictException('Email already in use');
      }
      updates.email = dto.email.toLowerCase();
    }

    if (dto.newPassword) {
      if (!dto.currentPassword) {
        throw new ForbiddenException(
          'Current password is required to change password',
        );
      }
      const isMatch = await bcrypt.compare(
        dto.currentPassword,
        user.passwordHash,
      );
      if (!isMatch) {
        throw new ForbiddenException('Invalid current password');
      }
      updates.passwordHash = await bcrypt.hash(dto.newPassword, 12);
    }

    let updated: any;
    if (role === 'passenger') {
      updated = await this.prisma.passenger.update({
        where: { id: userId },
        data: updates,
      });
    } else if (role === 'driver') {
      updated = await this.prisma.driver.update({
        where: { id: userId },
        data: updates,
      });
    } else if (role === 'company') {
      updated = await this.prisma.busCompany.update({
        where: { id: userId },
        data: updates,
      });
    } else if (role === 'admin') {
      updated = await this.prisma.admin.update({
        where: { id: userId },
        data: updates,
      });
    } else {
      throw new ForbiddenException('Invalid role');
    }

    const safeUpdated = this.stripSensitiveFields(updated);

    return {
      message: 'Profile updated successfully',
      user: safeUpdated,
    };
  }

  async updateNfcCard(passengerId: string, nfcUid: string | null) {
    const passenger = await this.prisma.passenger.findUnique({
      where: { id: passengerId },
    });
    if (!passenger) {
      throw new NotFoundException('Passenger not found');
    }

    const normalized = nfcUid ? nfcUid.trim() : null;
    if (normalized) {
      const existing = await this.prisma.passenger.findFirst({
        where: { nfcUid: normalized, NOT: { id: passengerId } },
      });
      if (existing) {
        throw new ConflictException(
          'This NFC card UID is already linked to another account',
        );
      }
    }

    const updated = await this.prisma.passenger.update({
      where: { id: passengerId },
      data: { nfcUid: normalized || null },
    });

    return {
      message: normalized
        ? 'NFC card linked successfully'
        : 'NFC card unlinked successfully',
      nfcUid: updated.nfcUid ?? null,
    };
  }

  async forgotPassword(
    email: string,
    role: 'passenger' | 'driver' | 'company' = 'passenger',
  ) {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await this.findUserByEmailAndRole(normalizedEmail, role);
    const genericMessage =
      'If an account matches that email, a password reset token has been generated.';

    if (!user) {
      return { message: genericMessage };
    }

    const passwordVersion = createHash('sha256')
      .update(String(user.passwordHash || ''))
      .digest('hex')
      .slice(0, 16);

    const resetSecret = this.getResetTokenSecret();

    const resetToken = await this.jwtService.signAsync(
      {
        sub: user.id,
        role,
        purpose: 'password_reset',
        v: passwordVersion,
      },
      { secret: resetSecret, expiresIn: '15m' },
    );

    const isProd = this.configService.get<string>('NODE_ENV') === 'production';
    return {
      message: genericMessage,
      ...(isProd ? {} : { devResetToken: resetToken }),
    };
  }

  private getResetTokenSecret(): string {
    const secret = this.configService.get<string>('JWT_ACCESS_SECRET')?.trim();
    if (!secret) {
      throw new InternalServerErrorException(
        'JWT_ACCESS_SECRET is not configured for password reset tokens',
      );
    }
    return secret;
  }

  async resetPassword(token: string, newPassword: string) {
    const resetSecret = this.getResetTokenSecret();

    let payload: {
      sub: string;
      role: 'passenger' | 'driver' | 'company';
      purpose?: string;
      v?: string;
    };
    try {
      payload = await this.jwtService.verifyAsync(token, {
        secret: resetSecret,
      });
    } catch {
      throw new BadRequestException('Invalid or expired password reset token');
    }

    if (payload.purpose !== 'password_reset' || !payload.sub || !payload.role) {
      throw new BadRequestException('Invalid password reset token');
    }

    const user = await this.findUserByIdAndRole(payload.sub, payload.role);
    if (!user) {
      throw new NotFoundException('Account not found');
    }

    const expectedVersion = createHash('sha256')
      .update(String(user.passwordHash || ''))
      .digest('hex')
      .slice(0, 16);

    if (payload.v !== expectedVersion) {
      throw new BadRequestException(
        'This password reset token has already been used or invalidated',
      );
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    if (payload.role === 'passenger') {
      await this.prisma.passenger.update({
        where: { id: user.id },
        data: { passwordHash, refreshTokenHash: null },
      });
    } else if (payload.role === 'driver') {
      await this.prisma.driver.update({
        where: { id: user.id },
        data: { passwordHash, refreshTokenHash: null },
      });
    } else if (payload.role === 'company') {
      await this.prisma.busCompany.update({
        where: { id: user.id },
        data: { passwordHash, refreshTokenHash: null },
      });
    } else if (payload.role === ('admin' as string)) {
      await this.prisma.admin.update({
        where: { id: user.id },
        data: { passwordHash, refreshTokenHash: null },
      });
    }

    return { message: 'Password has been reset successfully' };
  }

  private stripSensitiveFields(user: Record<string, any>): Record<string, any> {
    const safeUser: Record<string, any> = {};
    for (const [key, value] of Object.entries(user)) {
      if (key !== 'passwordHash' && key !== 'refreshTokenHash') {
        safeUser[key] = value;
      }
    }
    safeUser._id = safeUser.id;
    return safeUser;
  }

  private async generateTokens(userId: string, role: JwtPayload['role']) {
    const payload: JwtPayload = { sub: userId, role };

    const accessSecret = this.configService.get<string>('JWT_ACCESS_SECRET')!;
    const refreshSecret = this.configService.get<string>('JWT_REFRESH_SECRET')!;
    const accessExpires =
      this.configService.get<string>('JWT_ACCESS_EXPIRES') || '15m';
    const refreshExpires =
      this.configService.get<string>('JWT_REFRESH_EXPIRES') || '7d';

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload as any, {
        secret: accessSecret,
        expiresIn: accessExpires as any,
      }),
      this.jwtService.signAsync(payload as any, {
        secret: refreshSecret,
        expiresIn: refreshExpires as any,
      }),
    ]);

    return { accessToken, refreshToken };
  }

  private async updateRefreshTokenHash(
    userId: string,
    refreshToken: string,
    role: string,
  ) {
    const hash = await bcrypt.hash(refreshToken, 12);
    if (role === 'passenger') {
      await this.prisma.passenger.update({
        where: { id: userId },
        data: { refreshTokenHash: hash },
      });
    } else if (role === 'driver') {
      await this.prisma.driver.update({
        where: { id: userId },
        data: { refreshTokenHash: hash },
      });
    } else if (role === 'company') {
      await this.prisma.busCompany.update({
        where: { id: userId },
        data: { refreshTokenHash: hash },
      });
    } else if (role === 'admin') {
      await this.prisma.admin.update({
        where: { id: userId },
        data: { refreshTokenHash: hash },
      });
    } else {
      throw new ForbiddenException('Invalid role');
    }
  }

  private async findUserByIdAndRole(
    userId: string,
    role: string,
  ): Promise<any> {
    switch (role) {
      case 'passenger':
        return this.prisma.passenger.findUnique({ where: { id: userId } });
      case 'driver':
        return this.prisma.driver.findUnique({ where: { id: userId } });
      case 'company':
        return this.prisma.busCompany.findUnique({ where: { id: userId } });
      case 'admin':
        return this.prisma.admin.findUnique({ where: { id: userId } });
      default:
        throw new ForbiddenException('Invalid role');
    }
  }

  private async findUserByEmailAndRole(
    email: string,
    role: string,
  ): Promise<any> {
    switch (role) {
      case 'passenger':
        return this.prisma.passenger.findUnique({ where: { email } });
      case 'driver':
        return this.prisma.driver.findUnique({ where: { email } });
      case 'company':
        return this.prisma.busCompany.findUnique({ where: { email } });
      case 'admin':
        return this.prisma.admin.findUnique({ where: { email } });
      default:
        throw new ForbiddenException('Invalid role');
    }
  }
}
