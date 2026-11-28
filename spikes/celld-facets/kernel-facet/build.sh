#!/usr/bin/env bash
# Assemble the kernel-as-a-facet copy of examples/external-vertical in a scratch directory.
#
#   bash build.sh /tmp/some-empty-dir
#
# Then, in that directory: start @substrat-run/dev-issuer on a free port, point OIDC_ISSUER in
# .dev.vars at it, and run `celld dev . --port 9878 --no-watch`. The spike ran on celld 0.6.3.
set -euo pipefail

out=${1:?usage: build.sh <empty scratch dir>}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)

cp -R "$repo/examples/external-vertical/." "$out/"
cd "$out"
npm install --no-audit --no-fund

# The facet: the published ScopeDO (kernel + workorder + notes), bundled into one inert Text module.
cp "$here/src/scope-facet.ts" src/
npx esbuild src/scope-facet.ts --bundle --format=esm --platform=neutral \
  --main-fields=module,main --conditions=workerd,worker,import \
  --external:cloudflare:workers --external:'node:*' --outfile=src/scope-facet.bundle.txt

# The supervisor (its forwarders are the 0.113 ScopeDO's methods, multi-line signatures included),
# and worker.ts with SCOPE re-pointed at it. wrangler.jsonc adds the loader and the Text rule.
cp "$here/src/supervisor.ts" "$here/src/worker.ts" src/
cp "$here/wrangler.jsonc" .

cat > .dev.vars <<'EOF'
OIDC_ISSUER=http://localhost:8898
OIDC_CLIENT_ID=substrat-dev
OIDC_CLIENT_SECRET=dev-issuer-checks-no-secret
SESSION_SECRET=substrat-local-dev-session-secret
EOF
echo "built in $out"
