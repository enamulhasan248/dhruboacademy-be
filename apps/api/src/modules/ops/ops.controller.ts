import { Body, Controller, Get, HttpCode, Module, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsNotEmpty, IsNumber, IsString, MaxLength } from 'class-validator';
import { Roles } from '../../common/auth/decorators';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { PayoutsModule } from '../payouts/payouts.module';
import { OpsService } from './ops.service';

export class SettingDto {
  @Type(() => Number) @IsNumber() value: number;
  @IsString() @IsNotEmpty() @MaxLength(500) reason: string;
}

/** W3-22 settings, W3-24 jobs, W3-25 monitoring (platform admin). */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('PLATFORM_ADMIN')
@Controller('admin')
export class OpsController {
  constructor(private readonly ops: OpsService) {}

  @Get('jobs')
  jobs() {
    return this.ops.jobs();
  }

  @HttpCode(200) @Post('jobs/:queue/:jobId/retry')
  retry(@Param('queue') queue: string, @Param('jobId') jobId: string) {
    return this.ops.retry(queue, jobId);
  }

  @Get('settings')
  settings() {
    return this.ops.settings();
  }

  @Patch('settings/:key')
  setSetting(@Ctx() ctx: RequestCtx, @Param('key') key: string, @Body() dto: SettingDto) {
    return this.ops.setSetting(ctx, key, dto.value, dto.reason);
  }

  @Get('monitoring/sharing')
  sharing() {
    return this.ops.sharing();
  }

  @Get('monitoring/sign-ins')
  signIns() {
    return this.ops.signIns();
  }

  @Get('monitoring/emails')
  emails() {
    return this.ops.emails();
  }
}

@Module({ imports: [PayoutsModule], controllers: [OpsController], providers: [OpsService], exports: [OpsService] })
export class OpsModule {}
