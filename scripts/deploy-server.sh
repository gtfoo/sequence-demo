#!/usr/bin/env bash
#
# Deploy the sequence-demo API. Runs ON THE DROPLET as `deploy`, invoked by
# GitHub Actions after it has copied release.tgz and this script into
# $APP_DIR/incoming/:
#
#     bash incoming/deploy-server.sh <git-sha>
#
# Shape copied from learn-thai's scripts/deploy.sh (phase 2 in INFRA.md): the
# bundle is built in Actions (ubuntu-24.04, x86_64, Node 22.23.2) with its
# production node_modules, unpacked into a NEW release directory, verified
# there, and only then made live by an atomic symlink flip. The live release is
# never written to, and a bad bundle never goes live: the previous one keeps
# serving. The static page is separate (rsynced to out/, served by Caddy).
set -euo pipefail

SHA=${1:?usage: deploy-server.sh <git-sha>}
APP_DIR=${APP_DIR:-/home/deploy/sequence-demo}
SERVICE=sequence-demo
PORT=3007
KEEP=3
LOCK=/var/lock/droplet-deploy.lock

log() { echo "[$(date -u +%H:%M:%S)] $*"; }

# ---------------------------------------------------------------- shared lock
# Nothing builds here, but an unpack plus a restart during another app's build
# is a memory spike the box should not stack, so take the lock anyway.
if { touch "$LOCK" && chmod 0666 "$LOCK"; } 2>/dev/null || [ -w "$LOCK" ]; then
  exec 9>>"$LOCK"
  flock -w 1800 9 || { echo "!! another deploy held the lock for 30 minutes" >&2; exit 1; }
  log "holding $LOCK"
else
  echo "!! WARNING: cannot open $LOCK - proceeding WITHOUT serialisation" >&2
fi

cd "$APP_DIR"
log "node $(node -v) on $(uname -m)"

TARBALL=incoming/release.tgz
[ -s "$TARBALL" ] || { echo "!! $TARBALL missing or empty - CI did not send a build" >&2; exit 1; }

# ------------------------------------------------------------------ unpack
mkdir -p releases
REL="releases/$(date -u +%Y%m%d-%H%M%S)-${SHA:0:12}"
STAGE="$REL.partial"
rm -rf "$STAGE"
mkdir "$STAGE"
tar -xzf "$TARBALL" -C "$STAGE"

# ------------------------------------------------- verify what CI sent
[ -f "$STAGE/server/index.mjs" ] || { echo "!! no server/index.mjs in the bundle" >&2; rm -rf "$STAGE"; exit 1; }
[ -d "$STAGE/node_modules/express" ] || { echo "!! no node_modules in the bundle" >&2; rm -rf "$STAGE"; exit 1; }
if [ -d "$STAGE/node_modules/jsdom" ]; then echo "!! dev dependencies in the bundle - CI must install with --omit=dev" >&2; rm -rf "$STAGE"; exit 1; fi

# ABI guard: CONSTRUCT, never just require. require('better-sqlite3') exits 0
# on a real mismatch because it never loads the binary. Run inside the release
# so it tests the binding this release will actually load.
if ! (cd "$STAGE" && node -e "new (require('better-sqlite3'))(':memory:').close()"); then
  echo "!! ABI mismatch: better-sqlite3 in this bundle does not load on $(uname -m) / node $(node -v)" >&2
  rm -rf "$STAGE"
  exit 1
fi
log "native binding constructs"

mv -T "$STAGE" "$REL"

# -------------------------------------------------------------- atomic flip
PREV=$(readlink current 2>/dev/null || true)
ln -sfn "$REL" current.next
mv -T current.next current
log "current -> $REL (was ${PREV:-nothing})"

rollback() {
  if [ -n "$PREV" ] && [ -d "$PREV" ]; then
    echo "!! rolling back to $PREV" >&2
    ln -sfn "$PREV" current.next && mv -T current.next current
    sudo systemctl restart "$SERVICE" || true
  else
    echo "!! nothing to roll back to (first release)" >&2
  fi
}

# ----------------------------------------------------------------- restart
log "restarting $SERVICE"
sudo systemctl restart "$SERVICE"

# ------------------------------------------------------------------ verify
# /api/health opens the database in DATA_DIR, so 200 with ok:true proves the
# binding, the env file and the data directory together, not just a process.
ok=0; body=""
for _ in $(seq 1 30); do
  if body=$(curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/health" 2>/dev/null) && printf '%s' "$body" | grep -q '"ok":true'; then ok=1; break; fi
  sleep 1
done
if [ "$ok" != 1 ]; then
  echo "!! /api/health did not answer ok on $PORT" >&2
  sudo systemctl status "$SERVICE" --no-pager | tail -20 >&2 || true
  rollback
  exit 1
fi
log "health ok on $PORT: $body"
printf '%s' "$body" | grep -q '"auth":true' || echo "!! WARNING: sign-in is off - AUTH_SECRET or AUTH_RESEND_KEY missing from the env file" >&2

# Captured, not piped: with pipefail `ss | grep -q` can return ss's SIGPIPE.
LISTENERS=$(ss -ltn 2>/dev/null || true)
if printf '%s\n' "$LISTENERS" | grep -q "0\.0\.0\.0:$PORT\|\[::\]:$PORT"; then
  echo "!! listening on all interfaces - Caddy must be the only entry point" >&2
  rollback
  exit 1
fi
log "bound to loopback only"

# ------------------------------------------------------------------- prune
LIVE=$(readlink current)
ls -1d releases/*/ 2>/dev/null | sed 's#/$##' | sort -r | tail -n +$((KEEP + 1)) | while read -r old; do
  [ "$old" = "$LIVE" ] || rm -rf "$old"
done
rm -f "$TARBALL"

log "deployed ${SHA:0:12}"
