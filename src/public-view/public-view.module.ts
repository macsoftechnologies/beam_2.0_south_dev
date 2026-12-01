import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';

import { IncidentsModule } from '../incidents/incidents.module';
import { ObservationsModule } from '../observations/observations.module';
import { SafetyInspectionsModule } from '../safety-inspections/safety-inspections.module';
import { SpotChecksModule } from '../spot-checks/spot-checks.module';
import { Building } from '../building/entities/building.entity';
import { Floor } from '../floor/entities/floor.entity';
import { Subcontractor } from '../subcontractor/entities/subcontractor.entity';
import { Room } from '../room/entities/room.entity';
import { PublicViewController } from './public-view.controller';
import { PublicViewService } from './public-view.service';

@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forFeature([Building, Floor, Subcontractor, Room]),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('JWT_SECRET') || 'your-secret-key',
      }),
    }),
    IncidentsModule,
    ObservationsModule,
    SafetyInspectionsModule,
    SpotChecksModule,
  ],
  controllers: [PublicViewController],
  providers: [PublicViewService],
  exports: [PublicViewService],
})
export class PublicViewModule {}
