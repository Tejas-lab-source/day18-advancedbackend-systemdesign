#!/bin/sh
# Starts the orchestrator again when it dies, like Kubernetes or systemd would.
# The pause makes the crash easy to see on video.
trap 'kill "$child" 2>/dev/null; exit 0' TERM INT
while true; do
  "$@" &
  child=$!
  wait "$child"
  echo "[SUPERVISOR] orchestrator process died (exit code $?), starting it again in ${RESTART_DELAY_SECONDS:-4}s"
  sleep "${RESTART_DELAY_SECONDS:-4}" &
  wait $!
done
