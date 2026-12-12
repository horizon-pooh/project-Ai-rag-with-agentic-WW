#!/usr/bin/env bash
set -euo pipefail
app_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
config="${SEARCH_COMPOSE_ENV:-$HOME/search-tool/config/docker-stack.env}"
[[ -f "$config" ]] || { echo 'Create the external docker-stack.env first; see docs/docker-deployment.md' >&2; exit 1; }
project=search-system
manifest=compose.search-api.yaml
if [[ "${1:-}" == "--embedding" ]]; then
  project=embedding-model
  manifest=compose.embedding.yaml
  shift
fi
# Interpolation settings contain paths/UIDs/image tags only; application secrets are a bind mount.
exec sudo docker compose --env-file "$config" --project-name "$project" \
  --project-directory "$app_dir" -f "$app_dir/$manifest" "$@"
