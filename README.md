# Dhrubo Academy — Backend

NestJS API + background worker, MySQL 8.4 (Prisma), Redis, S3-compatible storage (SeaweedFS).
Its sibling repo **dhruboacademy-fe** holds the Next.js web app.

```
apps/api          API (dist/main.js) and worker (dist/worker.js): one image, two commands
packages/db       Prisma schema, migrations, SQL triggers
packages/emails   email templates
packages/shared   API contract types (a copy also lives in the frontend repo: keep both in step)
deploy/           VPS stack: docker-compose.yml, deploy.sh, edge/ (shared Caddy), server/gh-deploy
```

## Branches and environments
| Branch | Site | Mailpit (caught email) |
|---|---|---|
| `production` | https://dhruboacademy.tech | https://mail.dhruboacademy.tech |
| `staging` | https://staging.dhruboacademy.tech (password, noindex) | https://mail-staging.dhruboacademy.tech |

Work on a feature branch → merge into `staging` → check it on the staging site → merge `staging` into `production`.
A push to either branch deploys it (`.github/workflows/deploy.yml`). Migrations run on every deploy
(forward-only: take a backup before a release that has one).

Not connected yet, by design: payments (`PAYMENT_GATEWAY=stub`), video (`VIDEO_PROVIDER=stub`), SMS. All email,
including verification and password-reset links, lands in that environment's Mailpit, never in real inboxes.

## Local development
```
docker compose up -d                  # MySQL :3307, Redis :6380, SeaweedFS :8333, Mailpit :8025
cp apps/api/.env.example apps/api/.env
pnpm install && pnpm db:setup
pnpm --filter @shikhi/api dev
```

## The server (Hostinger KVM 2, Ubuntu 24.04, 187.124.141.168)
```
/opt/dhruboacademy/
  edge.env                     basic-auth users for staging and Mailpit (see deploy/edge.env.example)
  bin/gh-deploy                the only command the GitHub Actions key may run
  production/  be/ fe/         clones on branch production
               be.env fe.env seaweedfs-s3.json
  staging/     be/ fe/  be.env fe.env seaweedfs-s3.json
```
Secrets live only in those files (chmod 600, never in git). Docker projects: `dhrubo-edge` (Caddy, ports 80/443),
`dhrubo-<env>-be`, `dhrubo-<env>-fe`, joined by the `dhrubo-edge` network.

Manual deploy: `sudo -iu deploy`, then `SSH_ORIGINAL_COMMAND="be staging" /opt/dhruboacademy/bin/gh-deploy`.

Useful commands (as deploy, in `/opt/dhruboacademy/<env>/be/deploy`, with `export APP_ENV=<env> ENV_DIR=/opt/dhruboacademy/<env>`):
```
docker compose -p dhrubo-$APP_ENV-be --env-file $ENV_DIR/be.env logs -f api worker
docker compose -p dhrubo-$APP_ENV-be --env-file $ENV_DIR/be.env exec mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" edtech'
# new admin (prints a temporary password) or a teacher with a chosen password:
docker compose -p dhrubo-$APP_ENV-be --env-file $ENV_DIR/be.env run --rm api node scripts/create-admin.mjs <email> "<Name>"
docker compose -p dhrubo-$APP_ENV-be --env-file $ENV_DIR/be.env run --rm -e ROLE=TEACHER -e PASSWORD='<pw>' api node scripts/create-admin.mjs <email> "<Name>"
```
Before going live with real payments/email: add the SSLCommerz adapter and set `NODE_ENV=production` in production's
`be.env`; set a real `SMTP_URL`; set up off-site backups.
