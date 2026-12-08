#!/usr/bin/env bash
# scripts/deploy.sh — the safe update procedure for discord-bot.
# Incident lesson: a recreate once wiped the SQLite DB, which lives ONLY in the named
# volume `discord-bot_bot-data` (music-bot mounts it at /app/data, DATABASE_URL=file:
# /app/data/lavamusic.db). Snapshot BEFORE any recreate, verify AFTER. NEVER run
# `docker compose down -v` or prune that volume. Multi-service `docker compose build`
# hangs on this host → build per-service under `timeout 900`.
# Usage: scripts/deploy.sh [--no-deploy] [--services "music-bot lx-proxy"] [--skip-db] [--rollback]
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"; cd "$REPO_ROOT"
if [[ -t 1 ]]; then C_G=$'\e[32m' C_Y=$'\e[33m' C_R=$'\e[31m' C_B=$'\e[36m' C_0=$'\e[0m'
else C_G='' C_Y='' C_R='' C_B='' C_0=''; fi
step() { printf '\n%s==>%s %s\n' "$C_B" "$C_0" "$*"; }
ok()   { printf '  %s ok %s %s\n' "$C_G" "$C_0" "$*"; }
warn() { printf '  %s !! %s %s\n' "$C_Y" "$C_0" "$*"; }
die()  { printf '  %s FAIL %s %s\n' "$C_R" "$C_0" "$*" >&2; exit 1; }

# ---- flags -----------------------------------------------------------------
SERVICES='music-bot lx-proxy ytdlp-proxy'; NO_DEPLOY=0; SKIP_DB=0; ROLLBACK=0
while (($#)); do case "$1" in
  --no-deploy) NO_DEPLOY=1 ;;
  --services)  SERVICES="$2"; shift ;;
  --skip-db)   SKIP_DB=1 ;;
  --rollback)  ROLLBACK=1 ;;
  *) die "unknown flag: $1 (see header)" ;;
esac; shift; done
(( ROLLBACK && NO_DEPLOY )) && die '--rollback and --no-deploy are mutually exclusive'
read -r -a SVCS <<< "$SERVICES"
BUILDABLE=(music-bot lx-proxy ytdlp-proxy); has() { [[ " ${SVCS[*]} " == *" $1 "* ]]; }  # lavalink: pulled image, never built
for s in "${SVCS[@]}"; do docker compose config --services 2>/dev/null | grep -qx "$s" || die "unknown service: $s"; done

declare -A IMG OLD_RB
for s in "${BUILDABLE[@]}"; do  # compose config JSON omits implicit image names → default <project>-<service>
  IMG[$s]="$(docker compose config --format json 2>/dev/null | jq -r --arg s "$s" '.services[$s].image // empty' || true)"
  [[ -n "${IMG[$s]}" ]] || IMG[$s]="discord-bot-$s"
done

# lavalink password comes from the (gitignored) runtime config, not the public default
LAVALINK_AUTH=$(grep -oE 'password: "[^"]+"' lavalink/application.yml | head -1 | cut -d'"' -f2)

step 'Preflight'; git rev-parse --git-dir >/dev/null || die 'not inside the git repo'
n=$(git status --porcelain | wc -l); (( n )) && { warn "$n uncommitted change(s):"; git status --porcelain | head -6 | sed 's/^/         /'; } || ok 'git tree clean'
: >/tmp/.deploy-probe.$$ && rm -f "/tmp/.deploy-probe.$$" && ok '/tmp writable' || die '/tmp is not writable'
step 'bot/ codegen + typecheck (warn only)'
(cd bot && bun run generate) | tail -n 2
changed=$({ git diff --name-only HEAD -- bot; git ls-files -o --exclude-standard -- bot; } | sed 's|^bot/||' | sort -u)
tsc_log=$(cd bot && timeout 300 bunx tsc --noEmit 2>&1 || true)   # ~60 pre-existing errors upstream
new_errs=''; [[ -n $changed && -n $tsc_log ]] && new_errs=$(grep -F -f <(printf '%s\n' "$changed") <<<"$tsc_log" || true)
if [[ -n $new_errs ]]; then warn 'type errors in changed files:'; sed 's/^/         /' <<<"$new_errs" | head -10
else ok "tsc: $(grep -c 'error TS' <<<"$tsc_log" || true) errors — all pre-existing, none in changed files"; fi

step 'Tag current images as :rollback'
if (( ROLLBACK )); then ok 'rollback mode: keeping tags as-is'
else for s in "${SVCS[@]}"; do [[ " ${BUILDABLE[*]} " == *" $s "* ]] || continue
  docker image inspect "${IMG[$s]}:latest" >/dev/null || die "${IMG[$s]}:latest missing"
  OLD_RB[$s]="$(docker image inspect -f '{{.Id}}' "${IMG[$s]}:rollback" 2>/dev/null || true)"
  if docker tag "${IMG[$s]}:latest" "${IMG[$s]}:rollback"; then ok "${IMG[$s]}:latest -> :rollback"; fi
done; fi

step 'Build (timeout 900s per service — multi-service compose builds hang here)'
if (( ROLLBACK )); then ok 'rollback mode: skipping build'
else for s in "${SVCS[@]}"; do [[ " ${BUILDABLE[*]} " == *" $s "* ]] || { ok "$s: not buildable, skipped"; continue; }
  if ! timeout 900 docker compose build "$s"; then
    for t in "${!OLD_RB[@]}"; do [[ -n "${OLD_RB[$t]}" ]] && docker tag "${OLD_RB[$t]}" "${IMG[$t]}:rollback" || true; done
    die "build failed: $s — :rollback tags restored, running stack untouched"
  fi; ok "built $s"
done; fi
(( NO_DEPLOY )) && { step 'Done'; ok '--no-deploy: images built, nothing recreated'; exit 0; }

if (( ROLLBACK )); then step 'Rollback: retag :rollback -> :latest'
  for s in "${SVCS[@]}"; do [[ " ${BUILDABLE[*]} " == *" $s "* ]] || continue
    docker image inspect "${IMG[$s]}:rollback" >/dev/null || die "${IMG[$s]}:rollback missing"
    if docker tag "${IMG[$s]}:rollback" "${IMG[$s]}:latest"; then ok "${IMG[$s]}:rollback -> :latest"; fi
  done
fi

snap=''   # snapshot the DB BEFORE any recreate — the incident lesson
if has music-bot && (( ! SKIP_DB && ! ROLLBACK )); then
  step 'Snapshot DB from named volume discord-bot_bot-data'
  mkdir -p backups; snap="backups/lavamusic-$(date +%Y%m%d-%H%M%S).db"
  docker run --rm -v discord-bot_bot-data:/data:ro -v "$PWD/backups":/backup alpine \
    cp /data/lavamusic.db "/backup/$(basename "$snap")"
  [[ -s $snap ]] || die "snapshot missing/empty: $snap — ABORTED, stack untouched"
  ok "snapshot: $snap ($(stat -c%s "$snap") bytes)"
fi

step "Recreate (${SVCS[*]}) — note: up -d --force-recreate does NOT rebuild"
docker compose up -d --force-recreate "${SVCS[@]}"

if has music-bot && (( ! SKIP_DB )); then
  step 'Verify DB survived the recreate'
  tries=0
  until docker exec music-bot test -s /app/data/lavamusic.db 2>/dev/null; do
    (( ++tries >= 12 )) && die 'lavamusic.db missing/empty in container — restore the snapshot into the volume NOW'
    sleep 5
  done
  ok "DB in container: $(docker exec music-bot stat -c%s /app/data/lavamusic.db 2>/dev/null || echo '?') bytes"
  vdb=$(mktemp /tmp/opencode/lavamusic-verify.XXXXXX 2>/dev/null || mktemp /tmp/lavamusic-verify.XXXXXX)
  docker cp music-bot:/app/data/lavamusic.db "$vdb" >/dev/null
  for t in Bot Dj Guild Playlist Role Setup Stay __drizzle_migrations; do
    printf '         %-22s %s rows\n' "$t" "$(sqlite3 "$vdb" "SELECT COUNT(*) FROM \"$t\";" 2>/dev/null || echo '?')"
  done; rm -f "$vdb"
fi

if has music-bot; then
  step 'music-bot log markers'; ready=0; dbok=0
  for i in {1..12}; do
    logs=$(docker logs music-bot --since 3m 2>&1 || true)
    grep -q 'is ready!' <<<"$logs" && ready=1; grep -qF '[DB] Connected' <<<"$logs" && dbok=1
    (( ready && dbok )) && break; sleep 5
  done
  (( ready )) && ok "log: 'is ready!'" || warn "log: 'is ready!' NOT seen — check: docker logs music-bot"
  (( dbok )) && ok "log: '[DB] Connected'" || warn "log: '[DB] Connected' NOT seen"
fi

step 'Health checks'; fail=0
for s in "${SVCS[@]}"; do
  st=$(docker inspect -f '{{.State.Status}}' "$s" 2>/dev/null || echo missing)
  [[ $st == running ]] && ok "$s: container Up" || { warn "$s: state=$st"; fail=1; }
done
chk() { local name=$1 url=$2; shift 2; local code; code=$(curl -fsS -o /dev/null -w '%{http_code}' --max-time 5 "$@" "$url" || echo 000)
  [[ $code == 200 ]] && ok "$name -> 200" || { warn "$name -> $code"; fail=1; }; }
has lx-proxy && { LXIP=$(docker inspect lx-proxy -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' 2>/dev/null);
  chk "lx-proxy: GET /health ($LXIP)" "http://$LXIP:4568/health"; }
has lavalink && { LLIP=$(docker inspect lavalink -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' 2>/dev/null);
  chk "lavalink: GET /v4/info ($LLIP)" "http://$LLIP:2333/v4/info" -H "Authorization: $LAVALINK_AUTH"; }

step 'Summary'
echo "  mode     : $([[ $ROLLBACK == 1 ]] && echo ROLLBACK || echo deploy) | services: ${SVCS[*]}"
[[ -n $snap && -f $snap ]] && echo "  snapshot : $snap"
if (( fail )); then warn 'RESULT: DEGRADED — inspect docker logs; recover with: scripts/deploy.sh --rollback'; else ok 'RESULT: OK'; fi
exit "$fail"
