import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Perm, Roles } from '../../common/auth/decorators';
import { IdPipe as uuid } from '../../common/ids';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { hashPassword, tempPassword } from '../auth/password';
import { CreateTeacherDto, ReasonDto, ResetPasswordDto, UpdateMeDto, UserListQuery } from './users.dto';
import { UsersService } from './users.service';

/** S-01 profile. */
@ApiTags('me')
@ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(private readonly users: UsersService) {}

  @Get()
  me(@Ctx() ctx: RequestCtx) {
    return this.users.authUser(ctx.userId!);
  }

  @Patch()
  update(@Ctx() ctx: RequestCtx, @Body() dto: UpdateMeDto) {
    return this.users.updateMe(ctx, dto);
  }
}

/** A-01, A-02 (platform admin only; others get 404). */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('PLATFORM_ADMIN')
@Controller('admin')
export class AdminUsersController {
  constructor(private readonly users: UsersService) {}

  @Perm('admin.users.view') @Get('users')
  list(@Query() q: UserListQuery) {
    return this.users.list(q);
  }

  @Perm('admin.users.view') @Get('users/:id')
  get(@Param('id', uuid) id: string) {
    return this.users.adminView(id);
  }

  @Perm('admin.teachers.create') @Post('teachers')
  async createTeacher(@Ctx() ctx: RequestCtx, @Body() dto: CreateTeacherDto) {
    const temp = tempPassword();
    const user = await this.users.createStaff(ctx, 'TEACHER', dto, await hashPassword(temp));
    return { user, tempPassword: temp }; // shown once (W3-04), never stored or emailed
  }

  @Perm('admin.users.suspend') @HttpCode(200) @Post('users/:id/suspend')
  suspend(@Ctx() ctx: RequestCtx, @Param('id', uuid) id: string, @Body() dto: ReasonDto) {
    return this.users.setStatus(ctx, id, 'SUSPENDED', dto.reason);
  }

  @Perm('admin.users.reactivate') @HttpCode(200) @Post('users/:id/reactivate')
  reactivate(@Ctx() ctx: RequestCtx, @Param('id', uuid) id: string, @Body() dto: ReasonDto) {
    return this.users.setStatus(ctx, id, 'ACTIVE', dto.reason);
  }

  @Perm('admin.users.deactivate') @HttpCode(200) @Post('users/:id/deactivate')
  deactivate(@Ctx() ctx: RequestCtx, @Param('id', uuid) id: string, @Body() dto: ReasonDto) {
    return this.users.setStatus(ctx, id, 'DEACTIVATED', dto.reason);
  }

  @Perm('admin.users.resetPassword') @HttpCode(200) @Post('users/:id/reset-password')
  async resetPassword(@Ctx() ctx: RequestCtx, @Param('id', uuid) id: string, @Body() dto: ResetPasswordDto) {
    if (dto.mode === 'email') {
      await this.users.adminReset(ctx, id, 'email');
      return { mode: 'email' };
    }
    const temp = tempPassword();
    await this.users.adminReset(ctx, id, 'temp', await hashPassword(temp));
    return { mode: 'temp', tempPassword: temp };
  }
}
