/**
 * The dev servers a scaffolded vertical runs — declared once, client-neutrally.
 *
 * `.claude/launch.json` is a Claude Desktop **adapter**: it lets the agent start
 * the server, open it in the Browser pane, and verify its own changes. Under
 * design/agent-surface.md §3 an adapter may route, describe and trigger but may
 * never *hold* substance — so the topology lives here, in the `substrat` block of
 * package.json that `substrat push` and the SessionStart hook already read, and
 * the client file is emitted from it (`pnpm lint:launch`, guarded in CI).
 *
 * A port is deliberately NOT a field. `portEnv` + `portFrom` say *where* the port
 * is bound; the number is read out of that file. Otherwise the declaration becomes
 * a second copy of a number whose first copy is the one that actually runs, and
 * with `autoPort: false` a stale copy is a hard boot failure — for an agent, mid
 * session, which is the worst possible audience for it.
 *
 * @typedef {object} DevServer
 * @property {string}   name      Entry name. Mirrors the `-n` label of the `dev` script.
 * @property {string}   run       pnpm script to run. With `dir`, the script in that subdir.
 * @property {string}  [dir]      Subdirectory of the project (a Vite app), if any.
 * @property {string}   portEnv   The env var that moves this port (`PORT`, `WEB_PORT`, …).
 * @property {string}   portFrom  Project-relative file binding it: `process.env.<portEnv> ?? N`. Or
 *                                 the `@substrat-run/*` package that binds it, when a project runs
 *                                 that package's command and holds no file of its own to read.
 *                                 `tools/launch-emit.mts` reads the package's source in this
 *                                 repository, where `N` may be a constant the package declares.
 * @property {Record<string,string>} [env] Env the `dev` script sets for this process.
 */

/**
 * Three processes: the local OIDC issuer, the generated entry that relies on it (run in
 * workerd by `substrat serve`, #3378), and the test dashboard. There is no web app to scaffold yet.
 *
 * The issuer is a separate PROCESS rather than a branch inside the API on purpose — that
 * is what keeps the vertical free of any dev-only auth path, and lets it be swapped for a
 * real issuer by changing `OIDC_ISSUER` alone.
 *
 * Neither port is bound in a file of the project: each is its command's own default, moved by
 * the same variable. `substrat serve` reads `ISSUER_PORT` too, so `ISSUER_PORT=… pnpm dev` moves
 * both ends of the sign-in together.
 */
export const DEV_SERVERS = [
  { name: 'issuer', run: 'issuer', portEnv: 'ISSUER_PORT', portFrom: '@substrat-run/dev-issuer' },
  { name: 'api', run: 'server', portEnv: 'PORT', portFrom: '@substrat-run/cli' },
  // The test dashboard (#756). 5290 — clear of the demo blocks (527x/528x/529x), which a
  // scaffold has no claim on (#983).
  { name: 'tests', run: 'test:ui', portEnv: 'VITEST_UI_PORT', portFrom: 'vitest.ui.config.ts' },
];
