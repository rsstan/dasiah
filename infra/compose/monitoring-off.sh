#!/usr/bin/env bash
# Stops and removes the containers of the Compose profile `monitoring` (label
# heatmap.monitoring=true) of one Compose project; their data volumes stay, so switching the
# profile on again keeps the history. Used by `pnpm monitoring:down` and by the VPS deployment
# when Terraform `monitoring = false`.
#   infra/compose/monitoring-off.sh [project]     (default: heatmap)
set -euo pipefail
project="${1:-heatmap}"
ids="$(docker ps -aq --filter "label=heatmap.monitoring=true" --filter "label=com.docker.compose.project=$project")"
if [ -n "$ids" ]; then
  # shellcheck disable=SC2086 # one id per word
  docker rm -f $ids > /dev/null
  echo "monitoring of $project removed"
else
  echo "monitoring of $project is not running"
fi
