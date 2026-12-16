// Env for API tests (D-036): compose MySQL db edtech_api_test, Redis db 15, S3 bucket edtech-media-test.
Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: process.env.API_TEST_DATABASE_URL ?? 'mysql://root:root@127.0.0.1:3307/edtech_api_test',
  REDIS_URL: process.env.API_TEST_REDIS_URL ?? 'redis://127.0.0.1:6380/15',
  JWT_ACCESS_SECRET: 'test-secret-test-secret-test-secret-123',
  WEB_ORIGIN: 'http://localhost:3000',
  API_PUBLIC_URL: 'http://localhost:4000',
  S3_ENDPOINT: 'http://127.0.0.1:8333',
  S3_BUCKET: 'edtech-media-test',
  S3_ACCESS_KEY_ID: 'localdev',
  S3_SECRET_ACCESS_KEY: 'localdev-secret',
  S3_FORCE_PATH_STYLE: 'true',
  VIDEO_WEBHOOK_SECRET: 'test-webhook-secret',
  MAIL_FROM: 'Shikhi Test <test@shikhi.example>',
  IP_HASH_SECRET: 'test-ip-secret',
  LOG_LEVEL: process.env.LOG_LEVEL ?? 'silent',
});
