# D-85 (#3752): the `node24-ffmpeg` container-pass runtime. Node 24 and ffmpeg, nothing else: the pass's
# code is fetched from the platform's door when the container starts, so no app code is ever in an image.
# Built and pushed by tools/pass-runtimes.mjs; its digest is pinned in
# packages/control-plane-api/src/pass-runtimes.ts.
FROM node:24-trixie-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
