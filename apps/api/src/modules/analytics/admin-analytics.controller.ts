import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Perm, PermAny, Roles } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { AdSpendDto, AnalyticsQuery, UpdateAdSpendDto } from './analytics.dto';
import { ReportsService } from './reports.service';

/** A-07 dashboard: metrics #1–#12 (requirements-trace.md maps each metric to its endpoint). */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('PLATFORM_ADMIN')
@Controller('admin')
export class AdminAnalyticsController {
  constructor(private readonly reports: ReportsService) {}

  @PermAny('admin.dashboard.view', 'admin.analytics.view') @Get('analytics/overview')
  overview(@Query() q: AnalyticsQuery) {
    return this.reports.overview(this.reports.period(q.from, q.to));
  }

  @Perm('admin.acquisition.view') @Get('analytics/acquisition')
  acquisition(@Query() q: AnalyticsQuery) {
    return this.reports.acquisition(this.reports.period(q.from, q.to));
  }

  @Perm('admin.coursePerf.view') @Get('analytics/courses')
  courses(@Query() q: AnalyticsQuery) {
    return this.reports.courses(this.reports.period(q.from, q.to), q.courseId);
  }

  @Perm('admin.sales.view') @Get('analytics/sales')
  sales(@Query() q: AnalyticsQuery) {
    return this.reports.sales(this.reports.period(q.from, q.to));
  }

  @Perm('admin.engagement.view') @Get('analytics/engagement')
  engagement(@Query() q: AnalyticsQuery) {
    return this.reports.engagement(this.reports.period(q.from, q.to));
  }

  @Perm('admin.acquisition.view') @Get('ad-spend')
  adSpend(@Query() q: AnalyticsQuery) {
    return this.reports.adSpend(this.reports.period(q.from, q.to));
  }

  @Perm('admin.acquisition.adSpend') @Post('ad-spend')
  addSpend(@Ctx() ctx: RequestCtx, @Body() dto: AdSpendDto) {
    return this.reports.addSpend(ctx, dto);
  }

  @Perm('admin.acquisition.adSpend') @Patch('ad-spend/:id')
  updateSpend(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: UpdateAdSpendDto) {
    return this.reports.updateSpend(ctx, id, dto);
  }

  @Perm('admin.acquisition.adSpend') @HttpCode(204) @Delete('ad-spend/:id')
  async deleteSpend(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    await this.reports.deleteSpend(ctx, id);
  }
}
