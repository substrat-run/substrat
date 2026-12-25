# A standing local workerd environment

One command starts, stops, resets and shows the status of a local copy of the hosted shape, one step
before a Cloudflare environment: Todo as a pushed-style vertical (`substrat.entry.scopes:
"new-supervised"`, so a new scope runs as a facet under the supervisor), served by the pinned
`workerd` (the version in `pnpm-lock.yaml`), with real sign-in at `@substrat-run/dev-issuer`.
It reuses what `substrat serve` already derives (`localConfigFor`, `localPlatform`, `localRouter`);
the one thing it adds is writing that config as the Cap'n Proto file `workerd serve` takes, because
workerd's wrangler front end has no Worker Loader binding (`capnp.mjs`).

```sh
pnpm install --filter '@substrat-run/demo-todo...'      # once; gives the pinned workerd
pnpm --filter '@substrat-run/demo-todo...' --filter '@substrat-run/dev-issuer...' --filter '@substrat-run/cli...' build

pnpm local-env start            # one workerd node on :8941, the issuer on :8940
pnpm local-env status
pnpm local-env prove            # exits non-zero on the first thing it cannot show
pnpm local-env stop
pnpm local-env reset            # stop, then delete the data folder and the scratch copy

pnpm local-env start --cluster  # two nodes (:8941, :8942) on one local MinIO bucket (:8947)
pnpm local-env node a stop      # planned stop (SIGTERM);  `node a kill` is kill -9;  `node a start` rejoins
```

## Rules it keeps

- Loopback only: every listener is `127.0.0.1` (MinIO's API also answers on `[::1]`, still loopback), and the worker's own network is `local` alone, so it
  reaches the issuer and nothing else (no internet, no cloud credential, no sign-in to TEST or production).
- Ports `8940`–`8949`, none a demo's (`LOCAL_ENV_*_PORT` overrides). Data under
  `~/.substrat-local/workerd-env` (`LOCAL_ENV_DIR`), outside the repo. The scratch copy of Todo is
  `demos/todo/.workerd-uploaded/local-env/`, gitignored build output.
- Ceilings, checked every 3 s: a node over `LOCAL_ENV_MEM_MB` (1536) is killed, the whole folder over
  `LOCAL_ENV_DISK_MB` (4096) stops the environment.
- Stopped by default: nothing starts on its own, and it stops itself after `LOCAL_ENV_IDLE_MIN` (60)
  minutes with no request.
- Nothing is installed globally. The cluster needs a `minio` at `~/.substrat-local/bin/minio` (or on PATH, or
  `LOCAL_ENV_MINIO`); its API and console bind 127.0.0.1, with throwaway keys made on first start, test data
  only. MinIO is archived and gets no security fixes, so keep it to this use. Get the official binary and
  check its sum before making it executable (the tool also refuses a `minio` whose sha256 is not the pinned one,
  unless `LOCAL_ENV_MINIO_UNVERIFIED=1`):
  `gh release download RELEASE.2025-09-07T16-13-09Z -R minio/minio -p 'minio.darwin-arm64.RELEASE.2025-09-07T16-13-09Z*'`,
  `shasum -a 256` against the `.sha256sum` file, then `install -m 755` it into `~/.substrat-local/bin/minio`.

## What it will and will not touch

- The data folder must be absolute, and is never `/`, your home, the repository, a parent of either, or a
  place inside the repository; never a symbolic link. `start` makes it with a `.substrat-local-env` marker,
  and `stop`, `reset` and `node` act only on a folder holding it. An empty `LOCAL_ENV_DIR` is unset.
- It signals a process only while that process's command line still names this environment (the keeper's
  folder, a node's `do-storage` folder, the store's data folder), so a pid the system has reused is left alone.
- A start that fails takes down what it had started, workerd and the store included.
- Children get a small allow-list of the shell's environment (never `AWS_*` from your shell), and a ceiling
  that is not a positive number is refused rather than turned off.
- Tests: `pnpm test:local-env` (the folder and pid rules; also run in CI). `failed-start.test.mjs` runs the
  failed-start case against real workerd and MinIO, and skips where they are not installed.

## What `prove` shows

1. Sign-in through the local issuer (the browser's own round trip: door, picker, callback) and
   operations called as that person, with the scope a facet (its tables are in the facet's database, in
   no object-form database); another person is refused.
2. An ordinary scope moved into its facet and back (`/internal/facet-move`, `/internal/facet-rollback`)
   under constant writes: every acknowledged write is stored afterwards.
3. With `--cluster`: a planned stop, then a kill -9, of a node under writes: every acknowledged write
   is stored afterwards. A killed node's objects move to the other after its 20 s lease expires, so the
   proof allows a gap of about that size (it reports the longest it saw).

## What it cannot show

- Cloudflare itself: dispatch namespaces, the uploader and the push path, Durable Object placement,
  the real limits and billing of the platform's runtime. This is workerd, not Workers for Platforms.
- Real latency and cost: one machine, loopback, a local disk and a local bucket.
- Public addresses, TLS, custom hostnames and the router's tenant routing; the sign-in uses
  `http://127.0.0.1` and `http://localhost`.
- The platform's own entry in front of a pushed bundle, the control plane, the dashboard, billing.
- V8 isolation under a hostile tenant: a facet is an isolate in the loader's process.
- workerd's cluster mode is experimental (`--experimental`), and so are the guarantees it gives.
