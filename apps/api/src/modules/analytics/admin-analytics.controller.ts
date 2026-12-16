import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/auth/decorators';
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

  @Get('analytics/overview')
  overview(@Query() q: AnalyticsQuery) {
    return this.reports.overview(this.reports.period(q.from, q.to));
  }

  @Get('analytics/acquisition')
  acquisition(@Query() q: AnalyticsQuery) {
    return this.reports.acquisition(this.reports.period(q.from, q.to));
  }

  @Get('analytics/courses')
  courses(@Query() q: AnalyticsQuery) {
    return this.reports.courses(this.reports.period(q.from, q.to), q.courseId);
  }

  @Get('analytics/sales')
  sales(@Query() q: AnalyticsQuery) {
    return this.reports.sales(this.reports.period(q.from, q.to));
  }

  @Get('analytics/engagement')
  engagement(@Query() q: AnalyticsQuery) {
    return this.reports.engagement(this.reports.period(q.from, q.to));
  }

  @Get('ad-spend')
  adSpend(@Query() q: AnalyticsQuery) {
    return this.reports.adSpend(this.reports.period(q.from, q.to));
  }

  @Post('ad-spend')
  addSpend(@Ctx() ctx: RequestCtx, @Body() dto: AdSpendDto) {
    return this.reports.addSpend(ctx, dto);
  }

  @Patch('ad-spend/:id')
  updateSpend(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: UpdateAdSpendDto) {
    return this.reports.updateSpend(ctx, id, dto);
  }

  @HttpCode(204) @Delete('ad-spend/:id')
  async deleteSpend(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    await this.reports.deleteSpend(ctx, id);
  }
}
