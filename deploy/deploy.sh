#!/usr/bin/env bash
# Builds and (re)starts one backend environment. Run on the VPS from the repo clone, after the code is updated:
#   bash deploy/deploy.sh production|staging
# Normally started by deploy/server/gh-deploy (GitHub Actions push), which pulls the branch first.
set -euo pipefail
APP_ENV=${1:?usage: deploy.sh production|staging}
case "$APP_ENV" in production|staging) ;; *) echo "unknown environment: $APP_ENV" >&2; exit 2 ;; esac
export APP_ENV ENV_DIR=/opt/dhruboacademy/$APP_ENV
cd "$(dirname "$0")"
dc() { docker compose -p "dhrubo-$APP_ENV-be" --env-file "$ENV_DIR/be.env" -f docker-compose.yml "$@"; }

dc build
dc up -d --wait mysql redis s3 mailpit
# Creates the database if missing, applies new migrations (never drops), fixes trigger collation.
dc run --rm --no-deps api sh -c "cd /app/packages/db && node tools/setup-db.mjs"
dc up -d --wait --remove-orphans

# The shared proxy follows the production branch.
if [ "$APP_ENV" = production ]; then
  docker compose -p dhrubo-edge -f edge/docker-compose.yml up -d
  docker compose -p dhrubo-edge -f edge/docker-compose.yml exec -T caddy caddy reload --config /etc/caddy/Caddyfile
fi
docker image prune -f >/dev/null
echo "backend $APP_ENV deployed"
