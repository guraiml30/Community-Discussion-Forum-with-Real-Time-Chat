#!/usr/bin/env bash
# Agora: one command to build, start and health-check every service (macOS / Linux / WSL / Git Bash).
#   ./runall.sh            build + start everything and wait until healthy
#   ./runall.sh status     containers + health
#   ./runall.sh logs [svc] follow logs (api ws web db redis meili)
#   ./runall.sh test       API tests (logic + HTTP guards) inside a container
#   ./runall.sh stop       stop (data kept)
#   ./runall.sh reset      stop and delete all data
set -euo pipefail
cd "$(dirname "$0")"

ok()  { echo "  ✔ $*"; }
die() { echo "✖ $*" >&2; exit 1; }

command -v docker >/dev/null || die "Docker is not installed: https://docs.docker.com/get-docker/"
docker info >/dev/null 2>&1 || die "Docker is not running. Start Docker Desktop / the docker daemon."
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 (docker compose) is required."

up() { curl -fs -o /dev/null --max-time 3 "$1"; }
wait_for() { # name url tries
  printf "  %-6s" "$1"
  for ((i = 0; i < ${3:-120}; i++)); do up "$2" && { echo " up  $2"; return 0; }; printf "."; sleep 2; done
  echo " timeout"; docker compose logs --tail 40 "$1"; return 1
}

case "${1:-up}" in
  up|start)
    echo "▶ Building and starting: db, redis, meili, api, ws, web (first run ≈ 5–10 min)"
    docker compose up -d --build
    echo "▶ Waiting for services"
    wait_for api http://localhost:3201/health 150 || die "API failed"
    wait_for ws  http://localhost:3202/health 60  || die "Realtime gateway failed"
    wait_for web http://localhost:3200/login  120 || die "Web failed"
    cat <<'EOF'

All services are up!
  Web app       http://localhost:3200
  API health    http://localhost:3201/health
  Realtime      http://localhost:3202/health

  Demo logins (password demo1234):
    admin@agora.dev (Priya, admin) · mod@agora.dev (Rahul, moderator)
    alice@agora.dev (member)       · bob@agora.dev (member)
  Tip: open a second browser (or a private window) as Bob to watch chat live.
EOF
    ;;
  status) docker compose ps
          for s in "api http://localhost:3201/health" "ws http://localhost:3202/health" "web http://localhost:3200/login"; do
            set -- $s; if up "$2"; then ok "$1"; else echo "  ! $1 not responding"; fi; done ;;
  logs)   docker compose logs -f --tail 100 ${2:-} ;;
  test)   echo "▶ API tests"; docker run --rm -v "$PWD/apps/api:/src:ro" node:20-bookworm-slim sh -c "cp -r /src /app && cd /app && rm -rf node_modules dist && npm install --silent && npx prisma generate >/dev/null && npm test" ;;
  stop|down) docker compose down; ok "stopped (data kept)" ;;
  reset)  read -r -p "Delete ALL data? [y/N] " a; [[ $a =~ ^[Yy]$ ]] && docker compose down -v --remove-orphans && ok "all data removed" ;;
  *)      sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
