#!/usr/bin/env bash
# Checks the configuration of the profile `monitoring` with the tools of its own images (Docker
# only): Prometheus config, the unit tests of the alert rules, the Alertmanager configuration made
# by start.sh (with and without Telegram and the dead man's switch), Loki and Alloy.
#   pnpm monitoring:check
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mon="$root/infra/monitoring"
image() { sed -n "s|^ *image: \(.*$1.*\)$|\1|p" "$root/infra/compose/monitoring.yml" | head -1; }

echo "== prometheus"
docker run --rm -v "$mon/prometheus:/c:ro" -w /c --entrypoint promtool "$(image prom/prometheus)" check config prometheus.yml
docker run --rm -v "$mon/prometheus:/c:ro" -w /c --entrypoint promtool "$(image prom/prometheus)" test rules alerts.test.yml

echo "== alertmanager"
check_am() {
  docker run --rm -v "$mon/alertmanager:/etc/alertmanager:ro" "$@" --entrypoint /bin/sh "$(image prom/alertmanager)" \
    -c '/bin/sh -c "$(sed "s|^exec /bin/alertmanager.*|amtool check-config \"\$conf\"|" /etc/alertmanager/start.sh)"'
}
check_am
check_am -e ALERT_TELEGRAM_BOT_TOKEN=1:x -e ALERT_TELEGRAM_CHAT_ID=-100 -e ALERT_DEADMAN_URL=https://hc-ping.com/x

echo "== loki"
docker run --rm -v "$mon/loki:/c:ro" "$(image grafana/loki)" -config.file=/c/loki.yml -verify-config && echo "loki config valid"

echo "== alloy"
docker run --rm -v "$mon/alloy:/c:ro" "$(image grafana/alloy)" fmt /c/config.alloy > /dev/null && echo "alloy config valid"
