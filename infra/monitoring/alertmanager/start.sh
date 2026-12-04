#!/bin/sh
# Starts Alertmanager with a configuration made from the environment (plan B.9), so the bot token
# and the ping address of the external check never are in the repository or in a config file:
#   ALERT_TELEGRAM_BOT_TOKEN, ALERT_TELEGRAM_CHAT_ID   alerts to Telegram (both, or none)
#   ALERT_DEADMAN_URL                                  the Watchdog pings it every minute
# Without them alerts go nowhere (they are still visible in Alertmanager), which suits a laptop.
set -eu
conf=/tmp/alertmanager.yml
alerts=none
deadman=none

if [ -n "${ALERT_TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${ALERT_TELEGRAM_CHAT_ID:-}" ]; then
  case "$ALERT_TELEGRAM_CHAT_ID" in
    *[!0-9-]*) echo "ALERT_TELEGRAM_CHAT_ID must be a number (a group starts with -)"; exit 1 ;;
  esac
  printf '%s' "$ALERT_TELEGRAM_BOT_TOKEN" > /tmp/telegram-token
  alerts=telegram
fi
if [ -n "${ALERT_DEADMAN_URL:-}" ]; then
  printf '%s' "$ALERT_DEADMAN_URL" > /tmp/deadman-url
  deadman=deadman
fi

cat > "$conf" <<YAML
route:
  receiver: $alerts
  group_by: [alertname, service]
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 4h
  routes:
    - matchers: ['alertname="Watchdog"']
      receiver: $deadman
      group_wait: 0s
      group_interval: 1m
      repeat_interval: 1m

receivers:
  - name: none
YAML

if [ "$alerts" = telegram ]; then
  cat >> "$conf" <<YAML
  - name: telegram
    telegram_configs:
      - bot_token_file: /tmp/telegram-token
        chat_id: $ALERT_TELEGRAM_CHAT_ID
        parse_mode: HTML
        send_resolved: true
        message: '{{ template "dasiah.telegram" . }}'
YAML
fi
if [ "$deadman" = deadman ]; then
  cat >> "$conf" <<YAML
  - name: deadman
    webhook_configs:
      - url_file: /tmp/deadman-url
        send_resolved: false
YAML
fi

cat >> "$conf" <<YAML

templates:
  - /etc/alertmanager/templates/*.tmpl
YAML

echo "alerts: $alerts, dead man's switch: $deadman"
exec /bin/alertmanager --config.file="$conf" --storage.path=/alertmanager "$@"
