import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public, Roles, SuperAdmin } from '../../common/auth/decorators';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { MarketingDto } from './marketing.dto';
import { MarketingService } from './marketing.service';

/** What the website needs in its pages: the Pixel ID (while on) and the verification codes. All public by nature. */
@ApiTags('site')
@Controller('marketing')
export class MarketingController {
  constructor(private readonly marketing: MarketingService) {}

  @Public() @Get()
  forWeb() {
    return this.marketing.forWeb();
  }
}

/** Meta & Google page (D-060): Super Admin only; everyone else gets 404. */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('PLATFORM_ADMIN')
@SuperAdmin()
@Controller('admin/marketing')
export class AdminMarketingController {
  constructor(private readonly marketing: MarketingService) {}

  @Get()
  get() {
    return this.marketing.forAdmin();
  }

  @Put()
  save(@Ctx() ctx: RequestCtx, @Body() dto: MarketingDto) {
    return this.marketing.save(ctx, dto);
  }

  /** Sends one test event now, so a wrong ID or token shows at once. */
  @HttpCode(200) @Post('test')
  test(@Ctx() ctx: RequestCtx) {
    return this.marketing.test(ctx);
  }
}
