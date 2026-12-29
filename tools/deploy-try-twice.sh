#!/usr/bin/env bash
# Runs a deploy command with a time limit per try, and tries once more, after a pause of a minute,
# only when that limit was reached. A command that ends on its own, failing or not, ends the
# script with its own status, so a deploy that fails for a real reason still fails at once. At
# most two limits, the grace after each and the pause: 2 x 900 + 2 x 20 + 60 s, under 32 minutes.
#
#   bash tools/deploy-try-twice.sh <seconds> <command> [args…]
#
# Used by the builder's deploy step in ci.yml (deploy-test) and release.yml. That deploy pushes the
# builder's container image to the registry. That push is slow (3 min 36 s for its largest layer on
# a good run) and has at times made no progress at all, holding the step until the job's own limit
# and every deploy after it.
#
# The limit stops the whole process tree of the try, found before anything is signalled: wrangler
# starts `docker build` and `docker push` in their own process group and does not stop them when
# it is stopped itself, so a signal to the try's process group, or to wrangler alone, would leave
# the push running.
#
# A second try after a stopped first one is safe. `wrangler deploy` uploads the Worker before it
# pushes the image, so after a stopped push the new Worker runs with the container application's
# previous image, as it does for the seconds between those two steps in every deploy. The second
# try builds from the runner's image cache, uploads the Worker again, finds the layers the first
# try pushed already in the registry, and moves the container applications to the new image.
set -uo pipefail

if [ "$#" -lt 2 ] || ! [[ "$1" =~ ^[0-9]+$ ]]; then
  echo "usage: deploy-try-twice.sh <seconds> <command> [args...]" >&2
  exit 2
fi
limit="$1"
shift
grace=20
pause=60

# The process ids under $1, deepest first.
tree() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null); do
    tree "$child"
    echo "$child"
  done
}

# One try. Returns the command's own status, and sets `stopped` to 1 when the limit stopped it, so
# a command that exits 124 by itself is not read as stopped.
stopped=0
try_once() {
  local marker pid watchdog status sleeper
  stopped=0
  marker="$(mktemp)"
  rm -f "$marker"
  "$@" &
  pid=$!
  (
    sleep "$limit"
    : >"$marker"
    procs="$(tree "$pid") $pid"
    # shellcheck disable=SC2086 # one word per process id
    kill -TERM $procs 2>/dev/null
    sleep "$grace"
    # Listed again before the kill: a process started after the first list is killed with the
    # rest while its parent still lives. One whose parent has exited is re-parented away from the
    # tree and is not found here; the runner's own cleanup ends it with the job.
    again=""
    for p in $procs; do again="$again $(tree "$p")"; done
    # shellcheck disable=SC2086
    kill -KILL $procs $again 2>/dev/null
  ) &
  watchdog=$!
  wait "$pid"
  status=$?
  if [ -e "$marker" ]; then
    # Stopped by the limit, whatever the status: a command may answer the signal by exiting 0
    # (pnpm passes on its child's 0), and a deploy that ends exactly at the limit is simply run
    # once more. The watchdog finishes, killing whatever ignored the first signal, before the
    # next try starts.
    wait "$watchdog" 2>/dev/null
    rm -f "$marker"
    stopped=1
    return "$status"
  fi
  # Ended on its own before the limit: the watchdog and its sleep go, so nothing of the try
  # outlives it. The shell first, so it cannot go on to signal anything; then its sleep.
  sleeper="$(pgrep -P "$watchdog" 2>/dev/null)"
  kill "$watchdog" 2>/dev/null
  wait "$watchdog" 2>/dev/null
  # shellcheck disable=SC2086
  [ -z "$sleeper" ] || kill $sleeper 2>/dev/null
  rm -f "$marker"
  return "$status"
}

for try in 1 2; do
  try_once "$@"
  status=$?
  [ "$stopped" -eq 1 ] || exit "$status"
  echo "::warning::try $try of '$*' reached its limit of ${limit}s and was stopped"
  # A second push straight after one that made no progress has done the same, so it waits a little.
  [ "$try" -eq 2 ] || sleep "$pause"
done
exit 124
