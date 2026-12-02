import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../core/database/prisma.service';

@Injectable()
export class DriverService {
  constructor(private readonly prisma: PrismaService) {}

  async startShift(driverId: string) {
    const existing = await this.prisma.driver.findUnique({
      where: { id: driverId },
    });
    if (!existing) {
      throw new NotFoundException('Driver not found');
    }

    return this.prisma.driver.update({
      where: { id: driverId },
      data: { isOnShift: true },
    });
  }

  async endShift(driverId: string) {
    const existing = await this.prisma.driver.findUnique({
      where: { id: driverId },
    });
    if (!existing) {
      throw new NotFoundException('Driver not found');
    }

    return this.prisma.driver.update({
      where: { id: driverId },
      data: { isOnShift: false },
    });
  }
}
