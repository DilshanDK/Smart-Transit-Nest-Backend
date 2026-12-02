import { IsIn, IsNumber, IsOptional, IsString, Min } from 'class-validator';

export class CreatePayHereInitDto {
  @IsNumber()
  @Min(100)
  amount: number;

  @IsString()
  @IsOptional()
  currency?: string;

  @IsIn(['WEB', 'APP'])
  @IsOptional()
  platform?: 'WEB' | 'APP';
}
