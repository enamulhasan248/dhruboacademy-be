import { Module, type DynamicModule, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { CourseRoleGuard } from './common/auth/course-role.guard';
import { JwtAuthGuard } from './common/auth/jwt-auth.guard';
import { PermissionGuard } from './common/auth/permission.guard';
import { RolesGuard } from './common/auth/roles.guard';
import { AllExceptionsFilter } from './common/exception.filter';
import { RequestContextMiddleware } from './common/request-context.middleware';
import { AppThrottlerGuard, RedisThrottlerStorage } from './common/throttler';
import type { Env } from './config/env';
import { HealthController } from './health/health.controller';
import { InfraModule } from './infra/infra.module';
import { RedisService } from './infra/redis';
import { QueueModule } from './jobs/queue.module';
import { CommunityModule } from './modules/community/community.module';
import { SiteModule } from './modules/site/site.module';
import { AdminModule } from './modules/admin/admin.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { AuditModule } from './modules/audit/audit.controller';
import { AuthModule } from './modules/auth/auth.module';
import { CommerceModule } from './modules/commerce/commerce.module';
import { ContentModule } from './modules/content/content.module';
import { CoursesModule } from './modules/courses/courses.module';
import { LearningModule } from './modules/learning/learning.module';
import { MarketingModule } from './modules/marketing/marketing.module';
import { MediaModule } from './modules/media/media.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { OpsModule } from './modules/ops/ops.controller';
import { PaymentsModule } from './modules/payments/payments.module';
import { PayoutsModule } from './modules/payouts/payouts.module';
import { QuizzesModule } from './modules/quizzes/quizzes.module';
import { SettingsModule } from './modules/settings/settings.module';
import { UsersModule } from './modules/users/users.module';
import { PermissionsModule } from './modules/permissions/permissions.module';
import { PortsModule } from './ports/ports.module';

type Imports = NonNullable<DynamicModule['imports']>;

/** Domain modules shared by the API and the worker (added slice by slice). */
export const DOMAIN_MODULES: Imports = [SettingsModule, MarketingModule, NotificationsModule, PermissionsModule, UsersModule, AnalyticsModule, AuthModule, CoursesModule, QuizzesModule, ContentModule, MediaModule, LearningModule, PaymentsModule, CommerceModule, PayoutsModule, AuditModule, OpsModule, AdminModule, CommunityModule, SiteModule];

/** HTTP process. Guards run in the pipeline order of Arch §4: throttle → JWT → roles → course role → menu permission. */
@Module({})
export class AppModule implements NestModule {
  static forRoot(env: Env, extra: Imports = []): DynamicModule {
    return {
      module: AppModule,
      imports: [
        InfraModule.forRoot(env),
        PortsModule,
        QueueModule,
        ThrottlerModule.forRootAsync({
          inject: [RedisService],
          useFactory: (redis: RedisService) => ({
            throttlers: [{ name: 'default', ttl: 60_000, limit: 300 }], // tight per-route limits via @Throttle
            storage: new RedisThrottlerStorage(redis),
          }),
        }),
        ...DOMAIN_MODULES,
        ...extra,
      ],
      controllers: [HealthController],
      providers: [
        { provide: APP_GUARD, useClass: AppThrottlerGuard },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
        { provide: APP_GUARD, useClass: CourseRoleGuard },
        { provide: APP_GUARD, useClass: PermissionGuard },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
      ],
    };
  }

  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
