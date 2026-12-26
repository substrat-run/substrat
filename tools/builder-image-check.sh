#!/usr/bin/env bash
# Checks a built builder image (builder.Dockerfile) for what the source builds rely on, before it is
# pushed (tools/builder-deploy.sh) and on a pull request that changes how it is built (ci.yml,
# builder-image). Run from the checkout the image was built from.
#
#   bash tools/builder-image-check.sh <image>
#
# 1. The held store holds every file content the deploy's index lists (the index is written from
#    this checkout, as apps/builder cf:deploy writes it), so a push naming a held file finds it.
# 2. .toolchain-id is there, one sha256 line: source builds compare it.
# 3. The platform toolchain under /workspace/substrat is owned by root and writable by nobody else
#    (a symlink's own mode means nothing, so links are left out), so a project's install or build
#    script, run as substrat-build, cannot change it.
# 4. better-sqlite3 loads: the native module is built for the image's platform.
set -euo pipefail

image="${1:?usage: builder-image-check.sh <image>}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

node apps/builder/src/held-store.mjs index . "$work/index.json" >/dev/null
docker run --rm --entrypoint sh -v "$work/index.json:/tmp/index.json:ro" "$image" -c '
  set -e
  node -e "
    const { existsSync } = require(\"node:fs\");
    const { files } = require(\"/tmp/index.json\");
    const missing = files.filter((hash) => !existsSync(\"/workspace/held/\" + hash));
    if (missing.length) { console.error(\"held store: \" + missing.length + \" of \" + files.length + \" listed contents missing\"); process.exit(1); }
    console.log(\"1. held store: all \" + files.length + \" listed contents held\");
  "
  grep -qE "^[a-f0-9]{64}  -$" /workspace/substrat/.toolchain-id || { echo ".toolchain-id: missing or not one sha256 line" >&2; exit 1; }
  echo "2. .toolchain-id: $(cut -c1-12 /workspace/substrat/.toolchain-id)"
  writable="$(find /workspace/substrat ! -type l -perm /022 -print -quit)"
  [ -z "$writable" ] || { echo "toolchain: writable by group or others: $writable" >&2; exit 1; }
  owned="$(find /workspace/substrat ! -user root -print -quit)"
  [ -z "$owned" ] || { echo "toolchain: not owned by root: $owned" >&2; exit 1; }
  echo "3. toolchain: owned by root, writable by nobody else"
  cd /workspace/substrat/packages/adapter-sqlite
  node -e "new (require(\"better-sqlite3\"))(\":memory:\")"
  echo "4. better-sqlite3: loads on $(uname -m)"
'
