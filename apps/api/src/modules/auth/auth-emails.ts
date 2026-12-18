import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { Job } from 'bullmq';
import { ENV, type Env } from '../../config/env';
import { JobRegistry } from '../../jobs/job-registry';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';
import { AuthService } from './auth.service';

interface OutboxJob {
  outboxId: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}

/**
 * Email jobs for auth outbox events (X-07). The link token is created here, in the worker, so no secret is
 * ever stored in outbox_events; a retry creates a fresh link and invalidates the previous one.
 */
@Injectable()
export class AuthEmails implements OnModuleInit {
  constructor(
    private readonly registry: JobRegistry,
    private readonly auth: AuthService,
    private readonly users: UsersService,
    private readonly mail: NotificationsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit() {
    const verify = (j: Job<OutboxJob>) => this.verifyEmail(j.data);
    this.registry.handle('email', 'USER_REGISTERED', verify);
    this.registry.handle('email', 'EMAIL_VERIFICATION_REQUESTED', verify);
    this.registry.handle('email', 'PASSWORD_RESET_REQUESTED', (j: Job<OutboxJob>) => this.passwordReset(j.data));
    this.registry.handle('email', 'TEACHER_CREATED', (j: Job<OutboxJob>) => this.teacherWelcome(j.data));
    this.registry.handle('email', 'ADMIN_CREATED', (j: Job<OutboxJob>) => this.teacherWelcome(j.data));
  }

  private link(locale: string, path: string, token?: string) {
    return `${this.env.WEB_ORIGIN}/${locale}/${path}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
  }

  async verifyEmail(d: OutboxJob) {
    const u = await this.users.findById(d.aggregateId);
    const dedupeKey = `verify_email:${d.outboxId}`;
    if (!u || u.emailVerifiedAt || (await this.mail.wasSent(dedupeKey))) return 'skipped';
    const token = await this.auth.issueToken(u.id, 'EMAIL_VERIFY', u.emailNormalized);
    return this.mail.sendEmail({ template: 'verify_email', locale: u.preferredLocale, to: u.email, userId: u.id, dedupeKey, data: { name: u.fullName, url: this.link(u.preferredLocale, 'verify', token) } });
  }

  async passwordReset(d: OutboxJob) {
    const u = await this.users.findById(d.aggregateId);
    const dedupeKey = `password_reset:${d.outboxId}`;
    if (!u || u.status !== 'ACTIVE' || (await this.mail.wasSent(dedupeKey))) return 'skipped';
    const token = await this.auth.issueToken(u.id, 'PASSWORD_RESET', u.emailNormalized);
    return this.mail.sendEmail({ template: 'password_reset', locale: u.preferredLocale, to: u.email, userId: u.id, dedupeKey, data: { name: u.fullName, url: this.link(u.preferredLocale, 'reset', token) } });
  }

  /** Welcome for staff created by an admin: teachers (W3-04) and admins (W3-35, by role). */
  async teacherWelcome(d: OutboxJob) {
    const u = await this.users.findById(d.aggregateId);
    if (!u) return 'skipped';
    const template = u.role === 'PLATFORM_ADMIN' ? 'admin_welcome' : 'teacher_welcome';
    return this.mail.sendEmail({
      template,
      locale: u.preferredLocale,
      to: u.email,
      userId: u.id,
      dedupeKey: `${template}:${u.id}`,
      data: { name: u.fullName, loginUrl: this.link(u.preferredLocale, 'login'), expiresInHours: Number(d.payload.expiresInHours ?? 72) },
    });
  }
}
