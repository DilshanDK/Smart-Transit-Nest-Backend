import { IsBoolean } from 'class-validator';

export class VerifyBankDto {
  @IsBoolean()
  isBankVerified: boolean;
}
