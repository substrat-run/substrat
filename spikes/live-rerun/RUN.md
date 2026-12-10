Copy `worker.ts`, `vitest.config.ts` and `p.test.ts` to `demos/todo/.probe795/`, build, then from `demos/todo`:
`npx vitest run --config .probe795/vitest.config.ts --silent=false --disableConsoleIntercept`

The census: `R795=$PWD O795=/tmp/c795 NODE_OPTIONS="--require $PWD/spikes/live-rerun/census.cjs" pnpm --filter @substrat-run/demo-todo exec vitest run`, then `python3 -I sum.py`.
