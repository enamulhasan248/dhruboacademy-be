import { Body, Controller, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public } from '../../common/auth/decorators';
import { AppError } from '../../common/errors';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { ENV, type Env } from '../../config/env';
import { ChangePasswordDto, EmailDto, LoginDto, RegisterDto, ResetDto, TokenDto } from './auth.dto';
import { AuthService, type Issued } from './auth.service';

export const REFRESH_COOKIE = 'shikhi_rt';
const COOKIE_PATH = '/api/v1/auth';
const CSRF_HEADER = 'shikhi-web'; // web sends x-requested-with on /auth/refresh only (Arch §6 CSRF)

const tight = (limit: number) => Throttle({ default: { limit, ttl: 60_000 } });

/** V-05, S-01, T-01 (api-contract.md Auth). Refresh token lives only in an httpOnly cookie. */
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public() @tight(5) @Post('register')
  async register(@Ctx() ctx: RequestCtx, @Body() dto: RegisterDto, @Res({ passthrough: true }) res: Response) {
    return this.issue(res, await this.auth.register(ctx, dto));
  }

  @Public() @tight(20) @HttpCode(200) @Post('verify-email')
  verifyEmail(@Ctx() ctx: RequestCtx, @Body() dto: TokenDto) {
    return this.auth.verifyEmail(ctx, dto.token);
  }

  @ApiBearerAuth() @tight(3) @HttpCode(204) @Post('resend-verification')
  async resend(@Ctx() ctx: RequestCtx) {
    await this.auth.resendVerification(ctx);
  }

  @Public() @tight(10) @HttpCode(200) @Post('login')
  async login(@Ctx() ctx: RequestCtx, @Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    return this.issue(res, await this.auth.login(ctx, dto.email, dto.password));
  }

  @Public() @tight(30) @HttpCode(200) @Post('refresh')
  async refresh(@Ctx() ctx: RequestCtx, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (req.get('x-requested-with') !== CSRF_HEADER) throw new AppError('UNAUTHORIZED');
    try {
      const issued = await this.auth.refresh(ctx, req.cookies?.[REFRESH_COOKIE]);
      this.issue(res, issued);
      return { accessToken: issued.tokens.accessToken };
    } catch (e) {
      res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
      throw e;
    }
  }

  @Public() @HttpCode(204) @Post('logout')
  async logout(@Ctx() ctx: RequestCtx, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(ctx, req.cookies?.[REFRESH_COOKIE]);
    res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
  }

  @Public() @tight(5) @HttpCode(204) @Post('forgot')
  async forgot(@Ctx() ctx: RequestCtx, @Body() dto: EmailDto) {
    await this.auth.forgot(ctx, dto.email);
  }

  @Public() @tight(10) @HttpCode(204) @Post('reset')
  async reset(@Ctx() ctx: RequestCtx, @Body() dto: ResetDto) {
    await this.auth.reset(ctx, dto.token, dto.password);
  }

  @ApiBearerAuth() @tight(10) @HttpCode(200) @Post('change-password')
  async changePassword(@Ctx() ctx: RequestCtx, @Body() dto: ChangePasswordDto, @Res({ passthrough: true }) res: Response) {
    return this.issue(res, await this.auth.changePassword(ctx, dto.currentPassword, dto.newPassword));
  }

  private issue(res: Response, issued: Issued) {
    res.cookie(REFRESH_COOKIE, issued.refresh.token, {
      httpOnly: true,
      secure: true, // browsers accept Secure cookies on http://localhost too
      sameSite: 'lax',
      path: COOKIE_PATH,
      expires: issued.refresh.expiresAt,
    });
    return issued.tokens;
  }
}
