#!/bin/sh
set -eu

directory=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
team_home=${INFOHUB_TEAM_HOME:-/srv/infohub-team}

docker compose -f "$directory/compose.yaml" run --rm --no-deps -T \
  -v "$team_home/settings:/account-settings" -e INFOHUB_WEB_CONFIG=/account-settings/web.json \
  sync node server/deploy-128/account.mjs "$@"
docker compose -f "$directory/compose.yaml" up -d --no-build --force-recreate
