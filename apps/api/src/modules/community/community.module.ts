import { Module } from '@nestjs/common';
import { AdminCommunityController, CommunityController } from './community.controller';
import { CommunityService } from './community.service';

@Module({ controllers: [CommunityController, AdminCommunityController], providers: [CommunityService] })
export class CommunityModule {}
