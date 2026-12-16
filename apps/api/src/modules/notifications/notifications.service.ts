import { Inject, Injectable } from '@nestjs/common';
import { renderEmail, type EmailLocale, type TemplateData, type TemplateName } from '@shikhi/emails';
import { withSystem } from '@shikhi/db';
import { PrismaService } from '../../infra/prisma.service';
import { MESSAGE_CHANNELS, type MessageChannels } from '../../ports/message-channel';

export interface EmailRequest<K extends TemplateName> {
  template: K;
  locale: EmailLocale;
  to: string;
  userId?: string | null;
  data: TemplateData[K];
  /** e.g. `verify_email:<outboxId>`: a second call with the same key never sends again. */
  dedupeKey: string;
}

const DONE = new Set(['SENT', 'DELIVERED', 'SUPPRESSED']);
const SECRET_KEYS = /url|token|password/i; // links carry tokens: never stored in notification_logs

/** Sends through the MessageChannel port (X-11) with notification_logs as the delivery record (X-07). Worker only. */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(MESSAGE_CHANNELS) private readonly channels: MessageChannels,
  ) {}

  async wasSent(dedupeKey: string) {
    const l = await this.prisma.db.notificationLog.findUnique({ where: { dedupeKey }, select: { status: true } });
    return !!l && DONE.has(l.status);
  }

  async sendEmail<K extends TemplateName>(r: EmailRequest<K>): Promise<'sent' | 'skipped' | 'suppressed'> {
    const db = this.prisma.db;
    const channel = this.channels.get('EMAIL');
    const prior = await db.notificationLog.findUnique({ where: { dedupeKey: r.dedupeKey } });
    if (prior && DONE.has(prior.status)) return 'skipped';
    const safe = Object.fromEntries(Object.entries(r.data).filter(([k]) => !SECRET_KEYS.test(k)));
    const log =
      prior ??
      (await withSystem(db, 'email', (tx) =>
        tx.notificationLog.create({
          data: { channel: 'EMAIL', template: r.template, locale: r.locale, recipient: r.to, userId: r.userId ?? null, dedupeKey: r.dedupeKey, provider: channel.provider, payload: safe },
        }),
      ));
    const suppressed = await db.notificationSuppression.findUnique({
      where: { channel_addressNormalized: { channel: 'EMAIL', addressNormalized: r.to.trim().toLowerCase() } },
    });
    if (suppressed) {
      await withSystem(db, 'email', (tx) => tx.notificationLog.update({ where: { id: log.id }, data: { status: 'SUPPRESSED' } }));
      return 'suppressed';
    }
    try {
      const { providerMessageId } = await channel.send({ to: r.to, ...renderEmail(r.template, r.locale, r.data) });
      await withSystem(db, 'email', (tx) =>
        tx.notificationLog.update({ where: { id: log.id }, data: { status: 'SENT', sentAt: new Date(), providerMessageId, attempts: { increment: 1 } } }),
      );
      return 'sent';
    } catch (e) {
      await withSystem(db, 'email', (tx) =>
        tx.notificationLog.update({ where: { id: log.id }, data: { status: 'FAILED', attempts: { increment: 1 }, lastError: String((e as Error).message).slice(0, 1000) } }),
      );
      throw e; // BullMQ retries (email: 5, exponential from 30 s)
    }
  }
}
