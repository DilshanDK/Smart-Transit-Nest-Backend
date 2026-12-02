import { IsOptional, IsString } from 'class-validator';

export class UpdateNfcCardDto {
  @IsOptional()
  @IsString()
  nfcUid?: string | null;
}
