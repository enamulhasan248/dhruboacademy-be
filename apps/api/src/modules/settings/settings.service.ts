import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma.service';

/** platform_settings (seeded by 001_rules.sql). Admin edits: BE-5.6. */
@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async number(key: string, fallback: number): Promise<number> {
    const row = await this.prisma.db.platformSetting.findUnique({ where: { key }, select: { value: true } });
    const n = Number(row?.value);
    return Number.isFinite(n) ? n : fallback;
  }
}
