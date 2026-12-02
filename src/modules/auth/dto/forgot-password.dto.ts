import { IsEmail, IsIn, IsOptional } from 'class-validator';

export class ForgotPasswordDto {
  @IsEmail()
  email: string;

  @IsOptional()
  @IsIn(['passenger', 'driver', 'company'])
  role?: 'passenger' | 'driver' | 'company';
}
