# The builder studio's sandbox image — "the monorepo, warm" (builder-studio.md §4.1, #626).
#
# Context is the REPO ROOT (this file lives there so `wrangler` builds with the
# whole monorepo visible; .dockerignore keeps it sane). Everything expensive
# happens at build time — install + full build — so a session's cold start is
# container boot, not pnpm install.
#
# Base: cloudflare/sandbox — pinned to the @cloudflare/sandbox SDK version in
# apps/builder/package.json; the two MUST move together.
#
# The install comes before the sources (apps/builder/src/install-inputs.mjs): only the lockfile,
# the workspace file, every package.json and the bins checked in as files are in front of it. The
# install is the image's largest layer by far, and a build reading its cache from the image the
# last deploy pushed (tools/builder-deploy.sh) reuses it whenever those inputs are unchanged, so
# the registry already holds it and the push carries only the layers from `COPY . .` on.
FROM docker.io/cloudflare/sandbox:0.12.14@sha256:b8175e89ae5efd83987ffd5056f57c28c390fd5706d42ef70fb669e275248e7b AS install-inputs
COPY . /context
RUN node /context/apps/builder/src/install-inputs.mjs /context /inputs

FROM docker.io/cloudflare/sandbox:0.12.14@sha256:b8175e89ae5efd83987ffd5056f57c28c390fd5706d42ef70fb669e275248e7b

# The repo pins pnpm@10.10.0 via packageManager. The sandbox base image ships
# node WITHOUT corepack, so install pnpm the plain way — same pinned version.
RUN npm install -g pnpm@10.10.0

WORKDIR /workspace/substrat

# Warm node_modules (native modules built for linux/amd64 here — the one thing mode A can never
# verify, §3.1), from the install inputs alone. The copy is keyed on their content, so it and the
# installs are reused from the cache while they are unchanged.
#
# Only the members the image runs or copies from are installed: the root (whose node_modules is
# /workspace/node_modules), the toolchain a gate runs from here (cli, boundary-lint, model-emit and
# what they build on), the builder and its workspace packages, and the references the generator
# copies (demos/todo, portal-starter, the template through template-check). The docs, the
# dashboard, the console and the other platform apps and demos are not, so neither are their
# dependencies. A studio project and a source build install their own dependencies from the
# registry, in their own directories.
#
# The installs come in four steps, each its own layer and each selecting everything the one
# before it did, so a later step adds packages and takes none away. A push that stops part way
# leaves the registry holding the layers it finished, and the next try sends only the rest.
# pnpm installs the root with every selection, so the first layer is the root's own tooling.
COPY --from=install-inputs /inputs/ ./
ARG INSTALL_1="--filter @substrat-run/kernel..."
ARG INSTALL_2="${INSTALL_1} --filter @substrat-run/adapter-sqlite..."
ARG INSTALL_3="${INSTALL_2} --filter @substrat-run/adapter-cloudflare... --filter ./engines/*... --filter ./connectors/*... --filter @substrat-run/cli... --filter @substrat-run/control-plane-api..."
ARG INSTALL_4="${INSTALL_3} --filter @substrat-run/builder... --filter @substrat-run/demo-todo... --filter @substrat-run/portal-starter... --filter @substrat-run/template-check... --filter @substrat-run/ui... --filter @substrat-run/elements... --filter @substrat-run/dev-issuer... --filter @substrat-run/platform-host..."
# `set -f`: the selections are pnpm's patterns, not the shell's.
RUN set -f && pnpm install --frozen-lockfile ${INSTALL_1}
RUN set -f && pnpm install --frozen-lockfile ${INSTALL_2}
RUN set -f && pnpm install --frozen-lockfile ${INSTALL_3}
RUN set -f && pnpm install --frozen-lockfile ${INSTALL_4}

COPY . .

# The held files (#4196): every file of this checkout kept by content at /workspace/held, before
# the build can change one, so a push names a file the image holds instead of sending it. The
# install above wrote only under node_modules, which the store skips, and `COPY . .` laid every
# checkout file down after it. The deploy writes the index of the same checkout beside the worker
# (apps/builder cf:deploy).
RUN node apps/builder/src/held-store.mjs store /workspace/substrat /workspace/held

# Every installed member's dist, so the tier-1 gates and the generated apps' dev servers start
# instantly. The same selection as the last install: a member left out has no dependencies to build with.
RUN set -f && pnpm -r ${INSTALL_4} build

# The model phase precedes a project's package manifest. Published project deps
# take precedence once installed; this ancestor supplies the initial contract types.
RUN ln -s /workspace/substrat/node_modules /workspace/node_modules && mkdir -p /workspace/projects && printf '{"type":"module"}\n' > /workspace/projects/package.json

# Project installs/build scripts run as this user, without write access to the
# platform toolchain baked into the image. Each build gets its own container.
# The reference verticals (apps/builder/src/reference.ts) are hashed too: the
# generator copies from them, so two images differing only there build differently.
RUN (find packages/cli/dist packages/contracts/dist packages/boundary-lint/dist apps/builder/src -type f -exec sha256sum {} \; ; find packages/create-substrat/template apps/builder/project demos/todo packages/portal-starter \( -name node_modules -o -name dist \) -prune -o -type f -exec sha256sum {} \; ; sha256sum pnpm-lock.yaml builder.Dockerfile) | sort | sha256sum > .toolchain-id
RUN useradd --create-home --shell /bin/sh substrat-build && find /workspace/substrat -perm /022 -exec chmod go-w {} +

# Fail the BUILD, not a session, if the native module doesn't load on amd64.
RUN cd packages/adapter-sqlite && node -e "new (require('better-sqlite3'))(':memory:'); console.log('better-sqlite3 ok')"

# Generated-app dev ports (the demo convention the scaffolds follow) — exposed
# for local `wrangler dev`; production preview goes through exposePort.
EXPOSE 8871 5271
