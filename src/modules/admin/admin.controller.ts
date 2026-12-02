import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import { AdminService } from './admin.service';
import { PayoutCronService } from '../company/cron/payout.cron';
import { SettlePayoutDto } from './dto/settle-payout.dto';
import { VerifyBankDto } from './dto/verify-bank.dto';

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly payoutCronService: PayoutCronService,
  ) {}

  @Get('overview')
  async getOverview() {
    return this.adminService.getOverview();
  }

  @Get('payouts')
  async getPayouts(@Query('status') status?: 'PENDING' | 'SETTLED') {
    return this.adminService.getPayouts(status);
  }

  @Post('payouts/trigger')
  async triggerHybridPayouts() {
    const result = await this.payoutCronService.handleNightlyPayout();
    return {
      message: 'Hybrid payout batch triggered successfully',
      ...result,
    };
  }

  @Get('payouts/export-slips')
  async exportSlipsCsv(@Res() res: any) {
    const csv = await this.adminService.exportPendingSlipsCsv();
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=slips_cefts_batch_${new Date().toISOString().slice(0, 10)}.csv`,
    );
    return res.status(200).send(csv);
  }

  @Post('payouts/:payoutId/settle')
  async settlePayout(
    @Param('payoutId') payoutId: string,
    @Body() dto: SettlePayoutDto,
    @Req() req: any,
  ) {
    return this.adminService.settlePayout(
      payoutId,
      req.user.userId,
      dto.bankReferenceId,
    );
  }

  @Get('companies')
  async getCompanies() {
    return this.adminService.getCompanies();
  }

  @Patch('companies/:companyId/verify-bank')
  async verifyCompanyBank(
    @Param('companyId') companyId: string,
    @Body() dto: VerifyBankDto,
  ) {
    return this.adminService.verifyCompanyBank(companyId, dto.isBankVerified);
  }

  @Get('journeys/audit')
  async getAuditJourneys() {
    return this.adminService.getAuditJourneys();
  }
}
