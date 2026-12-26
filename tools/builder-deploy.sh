#!/usr/bin/env bash
# The builder's deploy, with its container image built and pushed here instead of inside
# `wrangler deploy`, so the build can read its cache from the image the last deploy pushed.
# ci.yml (deploy-test) and release.yml run it through tools/deploy-try-twice.sh.
#
#   bash tools/builder-deploy.sh test|prod
#
# 1. Signs docker in to the Cloudflare registry with short-lived credentials from
#    `wrangler containers registries credentials`, so the build can read the last image, and
#    signs it out again when the script ends, however it ends.
# 2. Builds builder.Dockerfile as `wrangler deploy` does (linux/amd64, no provenance), reading the
#    cache embedded in the image tagged `cache` and embedding its own (inline cache). An unchanged
#    lockfile and manifests reuse the install layer, which the registry already holds. With no
#    such image yet, or if the build reading it fails, the build runs without a cache.
#    A failed image check (3.) stops the deploy; nothing falls back from it. A second try pushes
#    the image the first built and checked, without building again.
# 3. Checks the image (tools/builder-image-check.sh) before anything is pushed.
# 4. Pushes it with `wrangler containers push`, under the commit and under `cache`.
# 5. Reads the digest the registry gave it and deploys with BUILDER_IMAGE set to that digest
#    reference, so wrangler-config names it for both container classes and `wrangler deploy`
#    builds and pushes nothing. A tag can move; the digest cannot.
#
# Without this script, `pnpm --filter @substrat-run/builder cf:deploy` still builds the image from
# the Dockerfile inside `wrangler deploy`, with no cache, as a deploy by hand always has.
set -euo pipefail

case "${1:-}" in
  test) suffix=-test script=cf:deploy:test ;;
  prod) suffix= script=cf:deploy ;;
  *) echo "usage: builder-deploy.sh test|prod" >&2; exit 2 ;;
esac
: "${CLOUDFLARE_ACCOUNT_ID:?CLOUDFLARE_ACCOUNT_ID is required}"

registry=registry.cloudflare.com
repo="substrat-builder-image$suffix"
# Where the last deploy left the image to read the cache from. A wrong guess only costs the cache.
cache_ref="$registry/$CLOUDFLARE_ACCOUNT_ID/$repo:cache"
commit="$(git rev-parse HEAD)"
wrangler() { pnpm --silent --filter @substrat-run/builder exec wrangler "$@"; }

# 1. Pull and push, for the cache read here and the push below. The credentials are read and masked
#    in one step (tools/registry-login.mjs). wrangler's own output is kept, not shown: on a failure
#    it gets a fixed line. Docker is signed out on every way out, a failed or stopped try included.
trap 'docker logout "$registry" >/dev/null 2>&1 || true' EXIT
creds="$(wrangler containers registries credentials "$registry" --pull --push --expiration-minutes 30 --json 2>/dev/null)" \
  || { echo "builder-deploy: wrangler could not issue registry credentials" >&2; exit 1; }
printf '%s' "$creds" | node tools/registry-login.mjs "$registry"
unset creds

# The registry cache is read by the docker driver only with the containerd image store.
if ! docker info --format '{{json .DriverStatus}}' | grep -q 'io.containerd.snapshotter.v1'; then
  echo "::warning::docker runs without the containerd image store, so the build cannot read the registry cache and runs cold"
fi

# 2. Build. A missing, damaged or refused cache never stops a deploy: if the build reading it fails,
#    it runs once more without it. A real build failure then fails twice, and stops the deploy.
build() {
  docker build --file builder.Dockerfile --platform linux/amd64 --provenance=false "$@" \
    --cache-to type=inline --tag "$repo:$commit" --tag "$repo:cache" --load .
}
# A second try (tools/deploy-try-twice.sh) pushes the image the first one built and checked, rather
# than building again: the same layers, so the registry already holds those the first push sent.
# The marker records the checked image's id, and only that exact image is taken.
checked="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/builder-image-checked-$commit"
image_id() { docker image inspect --format '{{.Id}}' "$repo:$commit" 2>/dev/null || true; }
if [ -s "$checked" ] && [ "$(image_id)" = "$(cat "$checked")" ]; then
  echo "builder-deploy: pushing the image an earlier try built and checked, $(cat "$checked")"
else
  if ! build --cache-from "type=registry,ref=$cache_ref"; then
    echo "::warning::builder-deploy: the build reading the registry cache failed, so it runs once more without it; the cache was not used"
    build
  fi

  # 3. Check.
  bash tools/builder-image-check.sh "$repo:$commit"
  image_id > "$checked"
fi

# 4. Push: the commit's tag first, the one the deploy reads its digest from; `cache` then finds
#    every layer already there.
#    The name wrangler pushed to is the one it prints, namespaced by the account it signed in as.
pushed="$(wrangler containers push "$repo:$commit" | tee /dev/stderr | sed -n 's/^Pushed image: //p' | tail -1)"
[ -n "$pushed" ] || { echo "builder-deploy: wrangler did not say where it pushed $repo:$commit" >&2; exit 1; }
wrangler containers push "$repo:cache"

# 5. The digest, as wrangler reads it after its own push: from RepoDigests, else the manifest.
remote="${pushed%:"$commit"}"
digest_ref="$(docker image inspect --format '{{json .RepoDigests}}' "$pushed" \
  | node -e 'const want = process.argv[1] + "@"; const found = JSON.parse(require("fs").readFileSync(0, "utf8")).find((d) => d.startsWith(want)); process.stdout.write(found ?? "")' "$remote")"
if [ -z "$digest_ref" ]; then
  digest="$(docker manifest inspect -v "$pushed" | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).Descriptor.digest)')"
  digest_ref="$remote@$digest"
fi
echo "builder-deploy: deploying $repo@${digest_ref##*@}"
BUILDER_IMAGE="$digest_ref" pnpm --filter @substrat-run/builder "$script"
