import { IsNumber, IsPositive } from 'class-validator';

export class SandboxCreditDto {
  @IsNumber()
  @IsPositive()
  amount: number;
}
