import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TrackingService } from './tracking.service';
import { TrackingGateway } from './tracking.gateway';
import { TrackingController } from './tracking.controller';
import { MockDriverService } from './mock-driver.service';

@Module({
  imports: [JwtModule.register({})],
  providers: [TrackingService, TrackingGateway, MockDriverService],
  controllers: [TrackingController],
})
export class TrackingModule {}
