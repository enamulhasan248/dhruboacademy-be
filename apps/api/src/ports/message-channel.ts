import { createTransport, type Transporter } from 'nodemailer';
import type { Env } from '../config/env';

export const MESSAGE_CHANNELS = Symbol('MessageChannels');

export type ChannelName = 'EMAIL' | 'SMS'; // = DB enum MessageChannel

export interface OutboundMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** X-11: callers send through a channel; SMS can be added later without changing them. */
export interface MessageChannel {
  readonly channel: ChannelName;
  readonly provider: string;
  send(m: OutboundMessage): Promise<{ providerMessageId: string | null }>;
}

/** SMTP adapter: Mailpit locally; SES / Resend adapters slot in here (Arch §12 Q2). */
export class SmtpEmailChannel implements MessageChannel {
  readonly channel = 'EMAIL' as const;
  readonly provider = 'smtp';
  private readonly tx: Transporter;
  constructor(private readonly env: Env) {
    this.tx = createTransport(env.SMTP_URL);
  }
  async send(m: OutboundMessage) {
    const info = await this.tx.sendMail({ from: this.env.MAIL_FROM, to: m.to, subject: m.subject, text: m.text, html: m.html });
    return { providerMessageId: info.messageId ?? null };
  }
}

/** Channel registry: `channels.get('EMAIL')`. No SMS adapter in phase 1 (Spec §1.3). */
export class MessageChannels {
  private readonly byName = new Map<ChannelName, MessageChannel>();
  constructor(channels: MessageChannel[]) {
    for (const c of channels) this.byName.set(c.channel, c);
  }
  get(name: ChannelName): MessageChannel {
    const c = this.byName.get(name);
    if (!c) throw new Error(`No ${name} channel configured`);
    return c;
  }
}
