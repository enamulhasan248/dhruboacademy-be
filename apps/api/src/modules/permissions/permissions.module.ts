import { Global, Module } from '@nestjs/common';
import { PermissionsService } from './permissions.service';

/** Global: the PermissionGuard and the users module need the service (its controller lives in UsersModule). */
@Global()
@Module({ providers: [PermissionsService], exports: [PermissionsService] })
export class PermissionsModule {}
