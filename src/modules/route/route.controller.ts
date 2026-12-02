import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles } from '../../core/decorators/roles.decorator';
import { RouteService } from './route.service';
import { CreateOrUpdateRouteDto } from './dtos/create-or-update-route.dto';

@Controller('routes')
export class RouteController {
  constructor(private readonly routeService: RouteService) {}

  @Get()
  async getAllRoutes() {
    return this.routeService.findAll();
  }

  @Get(':routeId')
  async getRouteById(@Param('routeId') routeId: string) {
    return this.routeService.findByRouteId(routeId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('company')
  @Post()
  @HttpCode(HttpStatus.OK)
  async createOrUpdateRoute(@Body() dto: CreateOrUpdateRouteDto) {
    return this.routeService.createOrUpdate(dto);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('company')
  @Delete(':routeId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteRoute(@Param('routeId') routeId: string) {
    return this.routeService.delete(routeId);
  }
}
