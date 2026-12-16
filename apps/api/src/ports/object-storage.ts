import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Env } from '../config/env';

export const OBJECT_STORAGE = Symbol('ObjectStorage');

export interface PresignedPost {
  url: string;
  fields: Record<string, string>;
  expiresAt: Date;
}

/** Private file storage (Arch §6 Media protection). Bytes never pass through the API. */
export interface ObjectStorage {
  readonly bucket: string;
  /** Browser upload; type and size are enforced by the policy (content-type eq, content-length-range). */
  presignPost(o: { key: string; contentType: string; maxBytes: number; ttlSeconds?: number }): Promise<PresignedPost>;
  /** Short-lived download URL; 5 min default (X-03). */
  presignGet(key: string, o?: { ttlSeconds?: number; downloadName?: string }): Promise<{ url: string; expiresAt: Date }>;
  head(key: string): Promise<{ sizeBytes: number; contentType: string | null } | null>;
  delete(key: string): Promise<void>;
  ping(): Promise<void>;
  /** Local / test only: create the bucket if missing. */
  ensureBucket(): Promise<void>;
}

export class S3ObjectStorage implements ObjectStorage {
  private readonly s3: S3Client;
  readonly bucket: string;

  constructor(env: Env) {
    this.bucket = env.S3_BUCKET;
    this.s3 = new S3Client({
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      // No keys in prod: the EC2 instance role provides credentials (Arch §10).
      credentials:
        env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
          ? { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY }
          : undefined,
    });
  }

  async presignPost({ key, contentType, maxBytes, ttlSeconds = 900 }: Parameters<ObjectStorage['presignPost']>[0]) {
    const { url, fields } = await createPresignedPost(this.s3, {
      Bucket: this.bucket,
      Key: key,
      Conditions: [
        ['content-length-range', 1, maxBytes],
        ['eq', '$Content-Type', contentType],
      ],
      Fields: { 'Content-Type': contentType },
      Expires: ttlSeconds,
    });
    return { url, fields, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
  }

  async presignGet(key: string, { ttlSeconds = 300, downloadName }: { ttlSeconds?: number; downloadName?: string } = {}) {
    const cmd = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentDisposition: downloadName ? `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}` : undefined,
    });
    const url = await getSignedUrl(this.s3, cmd, { expiresIn: ttlSeconds });
    return { url, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
  }

  async head(key: string) {
    try {
      const r = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { sizeBytes: Number(r.ContentLength ?? 0), contentType: r.ContentType ?? null };
    } catch (e) {
      if ((e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
      throw e;
    }
  }

  async delete(key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async ping() {
    await this.s3.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }

  async ensureBucket() {
    try {
      await this.ping();
    } catch {
      await this.s3.send(new CreateBucketCommand({ Bucket: this.bucket }));
    }
  }
}
