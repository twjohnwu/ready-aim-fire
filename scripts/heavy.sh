#!/usr/bin/env bash
# Runs one heavy command at a time across agents on this machine.
# Usage: scripts/heavy.sh <command> [args...]
set -u

LOCK=/tmp/raf-heavy.lock
WAIT_LIMIT=600
STALE_AFTER=900

if [ "$#" -eq 0 ]; then
  echo "usage: $0 <command> [args...]" >&2
  exit 64
fi

start=$SECONDS
until mkdir "$LOCK" 2>/dev/null; do
  mtime=$(stat -f %m "$LOCK" 2>/dev/null || stat -c %Y "$LOCK" 2>/dev/null)
  if [ -n "$mtime" ] && [ $(($(date +%s) - mtime)) -gt "$STALE_AFTER" ]; then
    echo "heavy.sh: removing stale lock $LOCK" >&2
    rmdir "$LOCK" 2>/dev/null && continue
  fi
  if [ $((SECONDS - start)) -ge "$WAIT_LIMIT" ]; then
    echo "heavy.sh: gave up waiting for $LOCK after ${WAIT_LIMIT}s" >&2
    exit 75
  fi
  sleep 2
done

trap 'rmdir "$LOCK" 2>/dev/null' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

"$@"
