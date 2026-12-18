import { Body, Controller, Get, HttpCode, Param, ParseEnumPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles, SuperAdmin } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { hashPassword, tempPassword } from '../auth/password';
import { UsersService } from '../users/users.service';
import { CopyTemplateDto, CreateAdminDto, RoleQuery, SavePermissionsDto } from './permissions.dto';
import { PermissionsService } from './permissions.service';

const ROLE = new ParseEnumPipe(['ADMIN', 'TEACHER']);

/** W3-32…35 (NEW): Super Admin only; everyone else gets 404. */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('PLATFORM_ADMIN')
@SuperAdmin()
@Controller('admin')
export class PermissionsController {
  constructor(
    private readonly perms: PermissionsService,
    private readonly users: UsersService,
  ) {}

  /** W3-32: Admins or Teachers with their permissions. */
  @Get('permissions/people')
  people(@Query() q: RoleQuery) {
    return this.perms.people(q.role);
  }

  @Get('permissions/people/:id')
  person(@Param('id', IdPipe) id: string) {
    return this.perms.person(id);
  }

  /** W3-33: replaces the person's permissions; takes effect on their next request. */
  @Put('permissions/people/:id')
  setPerson(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: SavePermissionsDto) {
    return this.perms.setPerson(ctx, id, dto.keys, dto.reason);
  }

  /** W3-34 */
  @Get('permissions/templates')
  templates() {
    return this.perms.templates();
  }

  @Put('permissions/templates/:role')
  setTemplate(@Ctx() ctx: RequestCtx, @Param('role', ROLE) role: 'ADMIN' | 'TEACHER', @Body() dto: SavePermissionsDto) {
    return this.perms.setTemplate(ctx, role, dto.keys, dto.reason);
  }

  @HttpCode(200) @Post('permissions/templates/:role/copy')
  copy(@Ctx() ctx: RequestCtx, @Param('role', ROLE) role: 'ADMIN' | 'TEACHER', @Body() dto: CopyTemplateDto) {
    return this.perms.copyTemplate(ctx, role, dto.userIds, dto.reason);
  }

  /** W3-35: Super Admins and Admins. */
  @Get('admins')
  admins() {
    return this.users.admins();
  }

  /** W3-35: new Admin with the Admin template; the temporary password is shown once. */
  @Post('admins')
  async createAdmin(@Ctx() ctx: RequestCtx, @Body() dto: CreateAdminDto) {
    const temp = tempPassword();
    const user = await this.users.createStaff(ctx, 'PLATFORM_ADMIN', { ...dto, sendWelcome: false }, await hashPassword(temp));
    return { user, tempPassword: temp };
  }
}
