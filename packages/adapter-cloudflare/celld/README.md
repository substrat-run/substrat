# Scope-host contract on celld

With the workspace installed and celld 0.6.3 on PATH, run from the repository root on Linux or macOS:

```sh
pnpm --filter '@substrat-run/adapter-cloudflare^...' build
NODE_OPTIONS="$(node tools/vitest/node-options.mjs)" pnpm --filter @substrat-run/adapter-cloudflare exec vitest run --config celld/vitest.config.mjs
```

Vitest runs the shared suite and the Cloudflare host coordinator in Node. The two
namespace proxies forward calls to the test worker on loopback. `celld dev` runs
the adapter's scope and control-plane Durable Objects with fresh SQLite stores.
The bridge encodes arguments and replies to preserve values such as `undefined`
across JSON. Native RPC serialization and the region router are outside
this suite. As in the workerd suite, modules are fixed at bundle time.

## The same suite on workerd

`CONTRACT_RUNTIME=workerd` in front of the same command runs the suite against one `workerd serve` instance of the
pinned `workerd` package instead of `celld dev`: no celld, no bucket, no cluster. The config is the one
`tools/local-env/capnp.mjs` writes (the Durable Objects on a `do-storage` disk, SQLite classes, a loopback-only
network), over the bundle `setup.mjs` makes. workerd refuses random values in a module's global scope, which celld
does not, so the bundle's banner serves the few ids the shared fixtures mint there from a fixed-seed generator until
the first request. The CI job `workerd-contract` runs it beside the celld job. 635 cases pass, 1 is skipped, in about 4½ minutes on a loaded laptop.
