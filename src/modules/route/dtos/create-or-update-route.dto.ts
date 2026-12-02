import { Type } from 'class-transformer';
import {
  IsArray,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class RouteStopLocationDto {
  @IsString()
  @IsOptional()
  type?: string;

  @IsArray()
  @IsNumber({}, { each: true })
  coordinates: number[];
}

export class RouteStopInputDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsNumber()
  @Min(0)
  @IsOptional()
  distanceFromStart?: number;

  @IsNumber()
  @IsOptional()
  latitude?: number;

  @IsNumber()
  @IsOptional()
  longitude?: number;

  @ValidateNested()
  @Type(() => RouteStopLocationDto)
  @IsOptional()
  location?: RouteStopLocationDto;
}

export class RoutePathGeoJsonDto {
  @IsString()
  @IsOptional()
  type?: string;

  @IsArray()
  coordinates: number[][];
}

export class CreateOrUpdateRouteDto {
  @IsString()
  @IsNotEmpty()
  routeId: string;

  @IsString()
  @IsNotEmpty()
  routeName: string;

  @IsString()
  @IsNotEmpty()
  startTerminal: string;

  @IsString()
  @IsNotEmpty()
  endTerminal: string;

  @IsNumber()
  @Min(0)
  @IsOptional()
  baseFare?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  ratePerKm?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RouteStopInputDto)
  @IsOptional()
  stops?: RouteStopInputDto[];

  @ValidateNested()
  @Type(() => RoutePathGeoJsonDto)
  @IsOptional()
  path?: RoutePathGeoJsonDto;

  @IsArray()
  @IsOptional()
  pathCoordinates?: number[][];
}
