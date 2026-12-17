import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { AdminSiteController, SiteController } from './site.controller';
import { SiteService } from './site.service';

@Module({ imports: [MediaModule], controllers: [SiteController, AdminSiteController], providers: [SiteService] })
export class SiteModule {}
