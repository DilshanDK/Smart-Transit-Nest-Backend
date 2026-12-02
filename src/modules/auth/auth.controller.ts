import {
  Controller,
  Post,
  Body,
  Get,
  Patch,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import {
  RegisterPassengerDto,
  LoginPassengerDto,
  LoginDriverDto,
  RefreshTokenDto,
  UpdateFcmTokenDto,
  RegisterCompanyDto,
  LoginCompanyDto,
  UpdateNfcCardDto,
  ForgotPasswordDto,
  ResetPasswordDto,
} from './dto';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() dto: LoginPassengerDto) {
    return this.authService.login(dto);
  }

  // ──────────────────────────────────────────────
  // PASSENGER ENDPOINTS
  // ──────────────────────────────────────────────

  @Post('passenger/register')
  async registerPassenger(@Body() dto: RegisterPassengerDto) {
    return this.authService.registerPassenger(dto);
  }

  @Post('passenger/login')
  @HttpCode(HttpStatus.OK)
  async loginPassenger(@Body() dto: LoginPassengerDto) {
    return this.authService.login(dto);
  }

  @Post('passenger/google')
  @HttpCode(HttpStatus.OK)
  async googleLoginPassenger(@Body('idToken') idToken: string) {
    return this.authService.googleLogin(idToken, 'passenger');
  }

  @Post('passenger/refresh')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('passenger')
  async refreshPassenger(
    @CurrentUser('userId') userId: string,
    @Body() dto: RefreshTokenDto,
  ) {
    return this.authService.refreshTokens(userId, 'passenger', dto);
  }

  // ──────────────────────────────────────────────
  // BUS COMPANY ENDPOINTS
  // ──────────────────────────────────────────────

  @Post('company/register')
  async registerCompany(@Body() dto: RegisterCompanyDto) {
    return this.authService.registerCompany(dto);
  }

  @Post('company/login')
  @HttpCode(HttpStatus.OK)
  async loginCompany(@Body() dto: LoginCompanyDto) {
    return this.authService.loginCompany(dto);
  }

  @Post('company/google')
  @HttpCode(HttpStatus.OK)
  async googleLoginCompany(@Body('idToken') idToken: string) {
    return this.authService.googleLogin(idToken, 'company');
  }

  @Post('company/refresh')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('company')
  async refreshCompany(
    @CurrentUser('userId') userId: string,
    @Body() dto: RefreshTokenDto,
  ) {
    return this.authService.refreshTokens(userId, 'company', dto);
  }

  // ──────────────────────────────────────────────
  // SUPER ADMIN ENDPOINTS
  // ──────────────────────────────────────────────

  @Post('admin/login')
  @HttpCode(HttpStatus.OK)
  async loginAdmin(@Body() dto: LoginPassengerDto) {
    return this.authService.loginAdmin(dto);
  }

  @Post('admin/refresh')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async refreshAdmin(
    @CurrentUser('userId') userId: string,
    @Body() dto: RefreshTokenDto,
  ) {
    return this.authService.refreshTokens(userId, 'admin', dto);
  }

  // ──────────────────────────────────────────────
  // DRIVER ENDPOINTS
  // ──────────────────────────────────────────────

  @Post('driver/verify')
  @HttpCode(HttpStatus.OK)
  async verifyDriver(@Body() dto: LoginDriverDto) {
    return this.authService.verifyDriver(dto);
  }

  @Post('driver/google')
  @HttpCode(HttpStatus.OK)
  async googleLoginDriver(@Body('idToken') idToken: string) {
    return this.authService.googleLogin(idToken, 'driver');
  }

  @Post('driver/refresh')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('driver')
  async refreshDriver(
    @CurrentUser('userId') userId: string,
    @Body() dto: RefreshTokenDto,
  ) {
    return this.authService.refreshTokens(userId, 'driver', dto);
  }

  // ──────────────────────────────────────────────
  // SHARED ENDPOINTS
  // ──────────────────────────────────────────────

  @Post('unified/google')
  @HttpCode(HttpStatus.OK)
  async googleLoginUnified(@Body('idToken') idToken: string) {
    return this.authService.googleLoginUnified(idToken);
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  async logout(@CurrentUser() user: { userId: string; role: string }) {
    return this.authService.logout(user.userId, user.role);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async getMe(@CurrentUser() user: { userId: string; role: string }) {
    return this.authService.getMe(user.userId, user.role);
  }

  @Patch('profile')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  async updateProfile(
    @CurrentUser() user: { userId: string; role: string },
    @Body()
    dto: {
      fullName?: string;
      email?: string;
      currentPassword?: string;
      newPassword?: string;
    },
  ) {
    return this.authService.updateProfile(user.userId, user.role, dto);
  }

  @Post('fcm-token')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('passenger', 'driver')
  async updateFcmToken(
    @CurrentUser('userId') userId: string,
    @CurrentUser('role') role: string,
    @Body() dto: UpdateFcmTokenDto,
  ) {
    return this.authService.updateFcmToken(userId, role, dto.token);
  }

  @Patch('nfc-card')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('passenger')
  async updateNfcCard(
    @CurrentUser('userId') userId: string,
    @Body() dto: UpdateNfcCardDto,
  ) {
    return this.authService.updateNfcCard(userId, dto.nfcUid ?? null);
  }

  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto.email, dto.role || 'passenger');
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  async resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto.token, dto.newPassword);
  }
}
