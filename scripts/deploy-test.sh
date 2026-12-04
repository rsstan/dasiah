#!/usr/bin/env bash
# Tests infra/deploy/deploy.sh on the throw-away end-to-end stack (project heatmap-e2e), without a
# registry and without git: the images built locally (heatmap/<name>:local, e.g. by pnpm e2e:up)
# are tagged deploytest/<name>:good, and deploytest/<name>:broken is the same except a gateway
# that never becomes healthy.
#   1. deploying `good` succeeds and is recorded;
#   2. deploying `broken` fails, is rolled back: the gateway runs the good image again and the
#      record still names `good`.
#   scripts/deploy-test.sh        (pnpm e2e:down afterwards removes the stack)
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

[ -f "$root/.e2e/.env" ] || { echo "no .e2e/.env: run pnpm e2e:up once"; exit 1; }

for name in tools identity transit-data accessibility places gateway web; do
  docker image inspect "heatmap/$name:local" > /dev/null || { echo "missing heatmap/$name:local (run pnpm e2e:up once)"; exit 1; }
  docker tag "heatmap/$name:local" "deploytest/$name:good"
  docker tag "heatmap/$name:local" "deploytest/$name:broken"
done
# A gateway that exits at once: its container never becomes healthy.
printf 'FROM deploytest/gateway:good\nCMD ["node", "-e", "process.exit(1)"]\n' | docker build -q -t deploytest/gateway:broken - > /dev/null

deploy() {
  APP_DIR="$work" DEPLOY_SRC="$root" ENV_FILE="$root/.e2e/.env" COMPOSE_PROJECT=heatmap-e2e \
    COMPOSE_FILES="infra/compose/docker-compose.yml infra/compose/e2e.yml" \
    IMAGE_REGISTRY=deploytest DEPLOY_GIT=0 DEPLOY_PULL=0 DEPLOY_PRUNE=0 DEPLOY_WAIT_S=240 \
    "$root/infra/deploy/deploy.sh" "$1"
}
gateway_image() {
  docker inspect --format '{{.Config.Image}}' "$(docker ps -q --filter label=com.docker.compose.project=heatmap-e2e \
    --filter label=com.docker.compose.service=gateway | head -1)"
}

echo "== 1. a good version"
deploy good
grep -q '^DEPLOYED_TAG=good$' "$work/deployed.env"
[ "$(gateway_image)" = deploytest/gateway:good ]
echo "PASS: good version deployed and recorded"

echo "== 2. a broken version"
set +e
deploy broken
code=$?
set -e
[ "$code" = 1 ] || { echo "FAIL: expected exit 1 (rolled back), got $code"; exit 1; }
[ "$(gateway_image)" = deploytest/gateway:good ] || { echo "FAIL: gateway runs $(gateway_image)"; exit 1; }
grep -q '^DEPLOYED_TAG=good$' "$work/deployed.env" || { echo "FAIL: record changed"; exit 1; }
echo "PASS: broken version refused and rolled back to good"
