import { IsNotEmpty, IsString } from 'class-validator';

export class SettlePayoutDto {
  @IsString()
  @IsNotEmpty()
  bankReferenceId: string;
}
