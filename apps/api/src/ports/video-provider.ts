import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Env } from '../config/env';
import type { ObjectStorage, PresignedPost } from './object-storage';

export const VIDEO_PROVIDER = Symbol('VideoProvider');

export type VideoUpload = { kind: 's3-post'; post: PresignedPost } | { kind: 'url'; url: string; headers?: Record<string, string> };

export interface VideoWebhookEvent {
  storageKey: string;
  status: 'READY' | 'FAILED';
  durationSeconds?: number;
  error?: string;
}

/**
 * Video host (Arch §12 Q1: Bunny Stream or Cloudflare Stream, undecided).
 * `provider` is the media_assets.provider value the adapter writes.
 */
export interface VideoProvider {
  readonly provider: 'S3' | 'BUNNY_STREAM' | 'CLOUDFLARE_STREAM';
  createUpload(o: { storageKey: string; mimeType: string; maxBytes: number }): Promise<VideoUpload>;
  /** After the browser upload finishes: real hosts start transcoding (PROCESSING); the stub is READY at once. */
  afterUpload(storageKey: string): Promise<{ status: 'PROCESSING' | 'READY' }>;
  /** Signed playback, 2 h, bound to the video (and IP when the host supports it). */
  playback(storageKey: string, o: { ttlSeconds?: number; ip?: string | null }): Promise<{ url: string; expiresAt: Date }>;
  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: string): boolean;
  parseWebhook(body: unknown): VideoWebhookEvent;
}

/** Stub: videos live in the private S3 bucket, no transcoding; webhook signed with VIDEO_WEBHOOK_SECRET. */
export class StubVideoProvider implements VideoProvider {
  readonly provider = 'S3' as const;
  constructor(
    private readonly storage: ObjectStorage,
    private readonly env: Env,
  ) {}

  async createUpload(o: { storageKey: string; mimeType: string; maxBytes: number }): Promise<VideoUpload> {
    return { kind: 's3-post', post: await this.storage.presignPost({ key: o.storageKey, contentType: o.mimeType, maxBytes: o.maxBytes }) };
  }

  async afterUpload() {
    return { status: 'READY' as const };
  }

  playback(storageKey: string, { ttlSeconds = 7200 }: { ttlSeconds?: number }) {
    return this.storage.presignGet(storageKey, { ttlSeconds });
  }

  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: string) {
    const sig = headers['x-webhook-signature'];
    if (typeof sig !== 'string') return false;
    const want = createHmac('sha256', this.env.VIDEO_WEBHOOK_SECRET).update(rawBody).digest('hex');
    return sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want));
  }

  parseWebhook(body: unknown): VideoWebhookEvent {
    const b = body as Partial<VideoWebhookEvent>;
    if (typeof b?.storageKey !== 'string' || (b.status !== 'READY' && b.status !== 'FAILED')) throw new Error('bad webhook body');
    return { storageKey: b.storageKey, status: b.status, durationSeconds: b.durationSeconds, error: b.error };
  }
}
