#!/bin/sh
# Brings up compose.yaml in CI without holding up the steps between.
#
#   ci-compose.sh start   in the background, as soon as the job has a checkout
#   ci-compose.sh wait    before the first step that needs the stack
#
# The two never run `up` at the same time: `wait` lets `start` finish first.
set -u

out=${RUNNER_TEMP:?}/compose-up

case ${1-} in
  start)
    rm -f "$out.status"
    (
      status=0
      docker compose up -d || status=$?
      echo "$status" >"$out.status"
    ) >"$out.log" 2>&1 &
    ;;
  wait)
    deadline=$(($(date +%s) + 300))
    while [ ! -s "$out.status" ]; do
      if [ "$(date +%s)" -ge "$deadline" ]; then
        cat "$out.log"
        echo 'docker compose up did not finish in time' >&2
        exit 1
      fi
      sleep 1
    done
    cat "$out.log"
    if [ "$(cat "$out.status")" != 0 ] || ! docker compose up -d --wait --wait-timeout 300; then
      docker compose logs
      exit 1
    fi
    ;;
  *)
    echo "usage: $0 start|wait" >&2
    exit 2
    ;;
esac
