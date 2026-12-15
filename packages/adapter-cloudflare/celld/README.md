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
