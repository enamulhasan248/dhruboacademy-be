import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module';
import { UsersModule } from '../users/users.module';
import { AuthController } from './auth.controller';
import { AuthEmails } from './auth-emails';
import { AuthService } from './auth.service';

@Module({ imports: [UsersModule, AnalyticsModule], controllers: [AuthController], providers: [AuthService, AuthEmails], exports: [AuthService] })
export class AuthModule {}
