/**
 * Boundary lint — the layer rules from CLAUDE.md, enforced mechanically
 * (master plan §5.6: "lint rules banning raw DB/fetch access"; §10 enforcement
 * table).
 *
 * WHY THIS IS STATIC ANALYSIS. Every other guardrail in the platform fails
 * loud: branded IDs fail at compile time, Zod fails at the boundary, `getScope`
 * fails closed on a mismatched pair, the state machine refuses to skip. The
 * layer rules are the ones that fail SILENTLY — `SELECT * FROM
 * workorder_time_entries` returns the right rows, the test passes, and the
 * vertical is now welded to an engine's private schema forever. R5 has no
 * runtime equivalent, which is exactly why it needs a linter.
 *
 * Rules:
 *   R1 star topology   an engine never imports another @substrat-run/engine-*
 *   R2 no raw access   module code imports no better-sqlite3, no adapters,
 *                      no node builtins, no `cloudflare:workers` — data access
 *                      is ctx.sql only and the host injects every capability.
 *                      `cloudflare:workers` is the workerd analogue of `node:*`
 *                      and belongs to the same ban for a sharper reason: it
 *                      exports an AMBIENT `env` (verified — `export const env:
 *                      Cloudflare.Env`), so one import hands module code every
 *                      binding and secret the vertical's script declares,
 *                      including its own `SCOPE` DO namespace. `ctx.sql` is
 *                      closed over one scope's storage and cannot reach
 *                      another; `env.SCOPE.idFromName(…)` can, which makes this
 *                      the one import that turns the scope boundary from
 *                      physical into advisory. Harness code (worker.ts,
 *                      *-do.ts) legitimately imports `DurableObject` from it
 *                      and is exempt, as it is for `node:*`. The test seams
 *                      (`@substrat-run/kernel/testing`, `contract-tests`,
 *                      `engine-test-kit`) are refused too: they build what module
 *                      code must not hold — operations no binder made (#1835).
 *   R3 no network      module code never calls fetch() or imports an HTTP client. The
 *                      one file that may reach out is the app's connector file, the
 *                      module `substrat.connectors` names: it calls the `fetch` its
 *                      context hands it, and never the global one. The routes file a
 *                      generated entry mounts (`substrat.entry.routes`) is host code for
 *                      this rule: that file alone, and not where module code reaches it
 *   R4 spine is sacred module operations never write _substrat_* tables (reads are
 *                      fine — timelines are projections). A generated, versioned SQL
 *                      migration may carry an explicit per-statement R4 marker to
 *                      tombstone old permission tuples after human review.
 *   R5 tables private  module code never references another module's tables in
 *                      SQL (decision 28) — engine data is reached via exported
 *                      in-scope functions; the stable surface is entity ids,
 *                      EntityRefs, and event payloads. One-time extraction
 *                      handoffs (decision 27) opt out explicitly with a
 *                      `boundary-lint-allow R5` … `boundary-lint-end R5` block.
 *   R6 no clock        module code never reads the wall clock (`new Date()`,
 *                      `Date.now()`) — the operation's instant is `ctx.now()`
 *                      (#812). The same class of ban as R2's `node:*`: a
 *                      capability the host owns and injects, so a scenario can
 *                      freeze it and a replay can control it. `new Date(value)`
 *                      with an argument is untouched — parsing a timestamp you
 *                      were given is not reading a clock. Code that must read
 *                      the REAL clock — a JWT whose `exp` a remote server
 *                      judges, host-driving code outside any operation — opts
 *                      out explicitly with a `boundary-lint-allow R6` …
 *                      `boundary-lint-end R6` block, the same reviewable hatch
 *                      R5 uses. Unlike R5's, this one has a recurring
 *                      legitimate case, so it is a hatch rather than a
 *                      one-time handoff.
 *   R7 no bare catch   module code never catches an engine error outside
 *                      `ctx.atomic` (#786, sequenced after #770 so the lint has
 *                      a mechanism to point at). An engine in-scope function
 *                      composed inside your transaction has no boundary of its
 *                      own, so a `catch` around it leaves you holding the
 *                      engine's partial writes — the rows its invariants were
 *                      protecting — and commits them. `ctx.atomic(() => …)` is
 *                      the boundary; inside one, catching is legal and the
 *                      callee's rows, events, links, grants and platform
 *                      intents are all discarded. See §2 and §7 of
 *                      docs/architecture/sub-transactions.md.
 *
 *                      `try`/`finally` with no `catch` is fine (it does not
 *                      swallow), and so is a catch that always rethrows
 *                      (`catch (e) { log(e); throw e }`) — the operation still
 *                      fails and the whole transaction rolls back, which is the
 *                      outcome the rule exists to preserve. There is NO
 *                      `boundary-lint-allow` hatch: unlike R5's one-time data
 *                      handoff or R6's real-clock JWT, there is no legitimate
 *                      reason to swallow an engine error unprotected, and a
 *                      hatch here would only ever be used to silence the rule.
 *   R8 no SELECT *     an ENGINE never reads with a star (#970, the mechanical
 *                      half of #771's seam). `SELECT *` pins the shape an engine
 *                      publishes to whatever its physical table currently holds,
 *                      so a vertical compiled against 0.3 and running against
 *                      0.4 reads a field that moved and gets WRONG DATA on a
 *                      screen — never a throw. A read names its columns
 *                      (`columnsOf(schema)`) and the value goes out through
 *                      `returns(schema, …)`. Engine packages only: a vertical
 *                      starring its own table has no seam to break, and R5
 *                      already stops it starring somebody else's. The reviewable
 *                      `boundary-lint-allow R8` … `boundary-lint-end R8` hatch
 *                      exists for the one shape that is not a seam — a migration
 *                      or maintenance read of the engine's own table where the
 *                      row never leaves the engine.
 *   R9 no local broker the pure host's peer broker (#1706,
 *                      `@substrat-run/adapter-sqlite/vertical-broker`) asserts a
 *                      calling vertical in-process, which is sound only where the
 *                      process IS the trust domain: a test, `server.ts`, `seed.ts`.
 *                      Every other file this walks — module code (where R2 also
 *                      fires) and every other harness file, `worker.ts` first —
 *                      may not import it, because a deployed entry that could
 *                      would be a caller naming itself. The one rule that reads
 *                      harness files; no hatch.
 *   R10 logged         a deployable vertical's worker mounts `invocationLog` as the
 *                      FIRST registration on its Hono app, with a `routerSecret`.
 *                      Without it the vertical writes no verified tenant stamp per
 *                      request, and the dashboard's Logs (Lines, Requests, Patterns)
 *                      is empty for it — silently, and a redeploy does not help.
 *                      First, because Hono wraps only what is registered after a
 *                      middleware — and a call handed the app (`door.mount(app)`,
 *                      `mountOperations(app, …)`) counts as a registration, since it
 *                      can register routes (#3526); with a secret, because an unverifiable mount
 *                      writes nothing. Applies to a package whose `src/worker.ts`
 *                      and `substrat.slug` make it deployable, over the app files
 *                      reachable from that entry by relative import — a node-only
 *                      `server.ts` harness has no router in front and is exempt.
 *                      `substrat push` reports it as a warning rather than refusing:
 *                      empty logs are a defect, not unsafe code. No hatch.
 *
 *   R11 bound map      a registration's handler map is never cast (#1835). The
 *                      registration takes `BoundOperations`, which only
 *                      `operationsFor(declaration)(handlers)` and
 *                      `undeclaredOperations(reason, handlers)` produce, and the
 *                      binder refuses a missing, extra, mistyped or cast ENTRY by
 *                      type. What no type can refuse is a cast of the WHOLE map —
 *                      `never` and `any` are assignable to anything — so that is
 *                      this rule: an `as` or `<T>` at the top of an `operations:`
 *                      value (or the shorthand, or the local name it hands over),
 *                      of a binder's handler argument, or of any ENTRY of the
 *                      handlers a binder is given — and a cast TO `BoundOperations`
 *                      or `ModuleRegistration['operations']` anywhere. A deliberate cast
 *                      sits in a `boundary-lint-allow R11` … `boundary-lint-end R11`
 *                      block, where a reviewer reads it.
 *
 *   R12 one list param module code never writes `IN (${…})` with one `?` per value (#2248).
 *                      A Durable Object refuses the 101st bound parameter, so the
 *                      hand-built list passes every small fixture and fails in
 *                      production on the first list that outgrew it. A list is ONE
 *                      JSON parameter: `IN ${list.sql}`, `list = inList(values)` from
 *                      `@substrat-run/contracts`. A list of fixed, short length sits
 *                      in a `boundary-lint-allow R12` … `boundary-lint-end R12` block.
 *
 *   R13 guarded CSV    module code never writes CSV by joining cells with `','` itself. A
 *                      spreadsheet runs a cell starting with `=`, `+`, `-` or `@` as a formula,
 *                      quoted or not, so a hand-built export hands whoever opens it a link or a
 *                      DDE call a stranger typed into a name field. Cells go through `csvCell`, a
 *                      file through `csvTable(header, rows)`, from `@substrat-run/contracts`. A
 *                      join that is not a CSV row sits in a `boundary-lint-allow R13` …
 *                      `boundary-lint-end R13` block.
 *
 *   R14 client calls   an app's pages call its own API through the client generated from its
 *                      model, never by hand (D-95). A hand-written call is a second description
 *                      of a declared thing: it compiles against nothing, so a moved field or a
 *                      list that grew pages reaches the screen as wrong data. The rule reads the
 *                      app's page source, not module code: in a vertical that declares
 *                      `substrat.client`, the directory each client is written into (up to its
 *                      `src`), and in one that declares none, `app/src`. It flags `fetch`,
 *                      `new WebSocket` and `new EventSource` given a literal that starts with
 *                      `/api`, outside generated files and tests. Where a client is declared it
 *                      refuses; elsewhere it is a WARNING (`Violation.warning`), which no gate
 *                      fails on, so apps that predate the client keep pushing. A call the client
 *                      cannot make yet sits in a `boundary-lint-allow R14 <reason>` …
 *                      `boundary-lint-end R14` block, and the allow line must say why. Under-fires
 *                      on a URL built elsewhere (`fetch(url)`, `fetch(base + '/api')`) and a call
 *                      through a wrapper; a text scanner cannot follow either.
 *
 * NUMBERING. Rule numbers are claimed WHEN THEY SHIP, not when they are
 * proposed. #786's "catch outside ctx.atomic" rule was drafted as R6 while
 * unbuilt; the no-clock rule landed first and took the number, so #786 shipped
 * as R7 — the issue title still says R6 because it predates #812
 * (docs/architecture/sub-transactions.md §2 records the renumbering). Two rules
 * sharing a number would be worse than a stale title.
 *
 * R7 AND THE PARSER QUESTION (#786 open question 1, decided here). R7 needs two
 * things R1–R6 do not: which identifiers are bound to an engine import, and
 * whether a call site sits lexically inside a `ctx.atomic` callback. Neither is
 * line-local, and both were the argument for pulling in the TypeScript compiler.
 * They are NOT, and this ships without one: `typescript` in `dependencies` is
 * ~20MB of runtime dependency in a package that has none today and installs into
 * every scaffolded vertical, to answer questions that need a token scanner
 * rather than a type checker. What R7 uses instead is `maskSource` — one pass
 * that blanks comments, string bodies and regex literals while preserving every
 * offset — after which brace matching over the masked text answers both
 * questions exactly. The pass runs ONLY on files that import an
 * `@substrat-run/engine-*` package at all, so the common case stays a set
 * lookup.
 *
 * The deliberate limits, stated rather than discovered (#786 open question 5 —
 * a rule that misfires gets suppressed wholesale, which is worse than no rule).
 * All three under-fire:
 *
 *   - R7 sees only calls written INSIDE the `try`, so an engine call moved into
 *     a local helper is missed.
 *   - An UNBRACED conditional rethrow as the catch's last statement
 *     (`catch (e) { if (rare) throw e; }`) sits at top level and is read as an
 *     always-rethrow. The braced form (`catch (e) { if (rare) { throw e } }`) is
 *     flagged, because there the throw is not the catch's last top-level
 *     statement and the catch runs on past it.
 *   - The rule is the `catch` CLAUSE, as #786 states it. The promise spelling —
 *     `await completeWorkOrder(ctx, x).catch(() => null)` — is the same bug and
 *     is not flagged. No module code in this repo writes it, and widening to it
 *     is a change to this file with fixtures, not a change of character.
 *
 * TABLE OWNERSHIP IS DERIVED FROM MIGRATIONS, NEVER DECLARED. A table is owned
 * by whichever module's `CREATE TABLE` made it. That fact ships inside the
 * published package (the SQL survives compilation into `dist/index.js`
 * verbatim), so ownership resolves identically from a workspace checkout or an
 * installed dependency. A manifest field restating it would be a second source
 * of truth, and second sources of truth drift.
 *
 * Ownership keys on the npm PACKAGE NAME, not the directory: a workspace link
 * and a node_modules install of the same engine are the same owner, so a
 * monorepo demo importing `@substrat-run/engine-workorder` is not accused of
 * reaching into a stranger's tables.
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { basename, dirname, join, posix, relative, sep } from 'node:path';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface Violation {
  /** Root-relative path. */
  file: string;
  /** 1-indexed, when the rule is line-anchored. */
  line?: number;
  rule: 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6' | 'R7' | 'R8' | 'R9' | 'R10' | 'R11' | 'R12' | 'R13' | 'R14';
  message: string;
  /** Reported, never failed on: R14 in an app that declares no client. */
  warning?: true;
}

/** The violations a gate fails on: every one but a warning. */
export const refusals = (violations: Violation[]): Violation[] => violations.filter((v) => !v.warning);
/** The warnings among `violations`. */
export const warnings = (violations: Violation[]): Violation[] => violations.filter((v) => v.warning);

/** A unit of module code: linted, and/or the owner of the tables it creates. */
export interface PackageSpec {
  /** Owner key — the npm package name. Ownership dedupes on this. */
  name: string;
  /** Absolute directory to scan. */
  dir: string;
  /** Apply the module rules here. `false` = contributes ownership only. */
  lint: boolean;
  /** R1 applies: an engine may not import a sibling engine. */
  engine: boolean;
  /** dir-relative paths exempt from module rules (composition roots). */
  harness: string[];
  /** Directory names to skip while walking. */
  skip?: string[];
}

export interface BoundaryLintConfig {
  /**
   * Local module-code packages. Each is linted AND owns the tables its
   * migrations create. `src` is resolved relative to the project root.
   */
  packages?: Array<{
    name?: string;
    src: string;
    engine?: boolean;
    harness?: string[];
  }>;
  /**
   * Ownership-only sources: installed modules whose tables are private to them.
   * Directories relative to root; defaults to every installed
   * `@substrat-run/engine-*`. Add third-party engines here.
   */
  externals?: string[];
  /** Harness filenames applied to every package that doesn't override them. */
  harness?: string[];
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const NODE_BUILTINS = new Set([
  'assert', 'buffer', 'child_process', 'cluster', 'crypto', 'dgram', 'dns',
  'events', 'fs', 'http', 'http2', 'https', 'net', 'os', 'path', 'perf_hooks',
  'process', 'readline', 'stream', 'string_decoder', 'timers', 'tls', 'url',
  'util', 'v8', 'vm', 'worker_threads', 'zlib',
]);

const HTTP_CLIENTS = new Set(['undici', 'node-fetch', 'axios', 'got', 'ky']);

/**
 * Harness = edge/server wiring, not module code reachable from a
 * ModuleRegistration. auth*.ts wires an authentication adapter (Better Auth,
 * OIDC, …) at the server edge — legitimately node/DB-touching. auth-do.ts is the
 * same adapter wiring hosted in a Durable Object (Better Auth over the DO's own
 * SQLite) — the workerd analogue of auth-node.ts; its `fetch` is the DO's request
 * interface, not a network call. worker.ts is the Cloudflare deployment entry
 * (the composition root that mounts the adapter + engines onto a Worker) — the
 * workerd analogue of server.ts. page.ts is a served SPA (an HTML/JS string the
 * worker returns) — its `fetch` is browser code, not module code, the same
 * edge-wiring class as worker.ts/routes.ts. do-contract.ts is the TYPE contract
 * of a Durable Object stub (auth-do.ts's callable shape, split out so node code
 * can import it without `cloudflare:workers`) — its `fetch` is a type signature,
 * not a call. assets.ts/assets.generated.ts are the inlined-SPA serving pair
 * (gen-assets.mjs): the generated file is the BUILT browser bundle as string
 * literals — its `fetch(` is browser code the worker serves, the same class as
 * page.ts, and it is gitignored, so linting it fails locally on content CI
 * never sees.
 */
export const DEFAULT_HARNESS = [
  'seed.ts',
  'server.ts',
  'index.ts',
  'auth.ts',
  'auth-node.ts',
  'auth-do.ts',
  'auth-adapters.ts',
  // The auth adapter's own table definitions (Better Auth's Drizzle schema),
  // imported only by auth-do.ts / server.ts. Same class as the rest of auth*.ts
  // and named separately only because the list is literal: its `new Date()`
  // defaults are the LIBRARY's storage contract, not a Substrat row's stamp, so
  // R6 has nothing to say about them.
  'auth-schema.ts',
  // The auth adapter's own network boundary: the transport that fetches a Client ID
  // Metadata Document, whose `client_id` IS an HTTPS URL. Same class as the rest of
  // auth*.ts and imported only by them. R3 bans `fetch` in module code because
  // capabilities come from `ctx` — but an issuer resolving a CIMD client has no `ctx`
  // and no connector to delegate to: fetching that document is what the OAuth draft
  // defines the client id to MEAN. The file exists separately from auth-do.ts precisely
  // so the guarantees it can and cannot make are reviewable in one place.
  'cimd-fetch.ts',
  // The auth adapter's other declared network boundary, in exactly `cimd-fetch.ts`'s class:
  // resolving an OIDC issuer URL to its discovery document (RFC 8414) when an operator SAVES
  // a custom sign-in provider. The issuer IS the relying party here — no `ctx`, no connector
  // to delegate to — and the file exists separately from the provider registry so the fetch
  // is reviewable in one place while the registry stays module code under the full rules.
  'provider-discovery.ts',
  // The auth adapter's BankID pieces — same class as the rest of auth*.ts, imported only
  // by them. `bankid-transport-node.ts` and `bankid-transport-hop.ts` (the hosted path,
  // through the platform's sign-in relay) are declared network boundaries exactly as
  // `cimd-fetch.ts` is: the issuer IS the relying party calling BankID's mTLS API, with
  // no `ctx` and no connector to delegate to, and the file exists separately so what it
  // can and cannot guarantee is reviewable in one place. The clock reads in the other two
  // are Better Auth's storage contract (order timestamps, config `updatedAt`) — the same
  // reasoning that puts `auth-schema.ts` here — not a Substrat row's stamp.
  'bankid.ts',
  'bankid-plugin.ts',
  'bankid-email-step.ts',
  'bankid-transport-node.ts',
  'bankid-transport-hop.ts',
  // The auth adapter's ask to the platform for its own social-relay client (#1544), in
  // `bankid-transport-hop.ts`'s class: no `ctx`, no connector, called from the worker only, and
  // kept apart from the claim it makes so what leaves the issuer is reviewable in one place.
  'social-relay-self.ts',
  // The hosted issuer's mail transport (#3374, decision (e)): the `EmailTransport` adapter Better
  // Auth's callbacks are handed, which writes each mail into the issuer's own intent journal. In
  // `cimd-fetch.ts`'s class: the issuer has no `ctx`, and the transport is the adapter seam an
  // issuer is built on, not a domain module's data access; its clock is the issuer's real one,
  // as the BankID plugin's is. It calls nobody.
  'email-intent.ts',
  // The issuer's own email provider: the same `EmailTransport` seam, sending through the
  // organisation's Microsoft 365 with the connector's credential, which the issuer keeps in its
  // own config table as BankID keeps its certificate. Host code in `email-intent.ts`'s class: no
  // `ctx`, the issuer's real clock, reached from the issuer's admin API and its Durable Object only.
  'email-provider.ts',
  // The hosted issuer's delivery broker (#3695): the class the uploader's supplied broker forwards
  // to, built from adapter-cloudflare's `defineDeliveryBrokerDO` because the issuer has no scope
  // object to register one. Host code in `auth-do.ts`'s class, imported only by `worker.ts`: it
  // records ids and times in the broker's own storage and reads its witness from the issuer object.
  'delivery-broker.ts',
  // Better Auth's account invitation, social email and SMS factor adapters. Their verification
  // lifetimes use the issuer's real clock, and their delivery is a server transport,
  // just like the BankID plugin above; neither is reachable from a domain module.
  'invitation-plugin.ts',
  'github-email-plugin.ts',
  'phone-plugin.ts',
  'twilio.ts',
  'do-contract.ts',
  // The per-instance CONFIG store hosted in a Durable Object — the durable half of
  // `/internal/configure`. Same class as auth-do.ts: the config a scope runs on is
  // not domain data, it is reached through a binding rather than `ctx.sql`, and the
  // `cloudflare:workers` import is the DO base class the runtime requires, not a
  // reach for the ambient env. `create-substrat` scaffolds one, so until this entry
  // existed every new project failed its own R2 gate on minute one.
  'config-do.ts',
  'oidc.ts',
  'worker.ts',
  'routes.ts',
  'page.ts',
  'assets.ts',
  'assets.generated.ts',
];

const SOURCE_FILE = /\.(ts|tsx|js|mjs)$/;

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

function* walk(dir: string, skip: Set<string>): Generator<string> {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (skip.has(name)) continue;
    const p = join(dir, name);
    let isDir: boolean;
    try {
      isDir = statSync(p).isDirectory();
    } catch {
      continue;
    }
    if (isDir) yield* walk(p, skip);
    else if (SOURCE_FILE.test(name)) yield p;
  }
}

/**
 * Every module specifier a file NAMES: static `import`/`export … from`, and a dynamic
 * `import()` or `require()` with a literal specifier.
 *
 * The dynamic half was missing until #1706's review, and its absence was a hole in every
 * rule built on this function — R1, R2, R3 and R9 alike. `await import('better-sqlite3')`
 * reaches the adapter exactly as the static form does, and a one-line rewrite evaded all
 * four bans. A ban a one-line change walks around is not a ban.
 *
 * What it still cannot see is a COMPUTED specifier (`import(base + name)`), which no text
 * scanner can resolve. That is the standing limit of a lint over a parser, and it is why
 * the bans that matter are backed by something that is not a lint: `@substrat-run/adapter-sqlite`
 * needs better-sqlite3, which no Workers bundle can carry, and its `vertical-broker` subpath
 * resolves to nothing under the `workerd`, `worker` and `browser` conditions.
 */
function importsOf(source: string): string[] {
  const specs: string[] = [];
  const re =
    /(?:^|\n)\s*(?:import|export)[^'"\n]*?from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g;
  for (let m: RegExpExecArray | null; (m = re.exec(source)); ) {
    const spec = m[1] ?? m[2];
    if (spec) specs.push(spec);
  }
  const dynamic = /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (let m: RegExpExecArray | null; (m = dynamic.exec(source)); ) {
    if (m[1]) specs.push(m[1]);
  }
  return specs;
}

/**
 * Every module specifier a file names, for following what reaches what ({@link routesFileOf}): {@link importsOf}'s
 * together with those read off the masked copy, where a clause is a clause however it is laid out.
 */
function importsHoweverWritten(source: string): string[] {
  const masked = maskSource(source);
  const specs = new Set(importsOf(source));
  for (const re of IMPORTS_MASKED) {
    for (const m of masked.matchAll(re)) {
      const end = m.index + m[0].length;
      specs.add(source.slice(end - m[1]!.length, end));
    }
  }
  return [...specs];
}

/** Each ends at its specifier's last character, which the mask has blanked and group 1 measures. */
const IMPORTS_MASKED = [
  /(?<![\w$.])(?:import|export)(?![\w$])[^;=()]*?(?<![\w$])from\s*['"]([^\S\n]*)(?=['"])/g,
  /(?<![\w$.])import\s*['"]([^\S\n]*)(?=['"])/g,
  /(?<![\w$.])(?:import|require)\s*\(\s*['"`](\s*)(?=['"`]\s*[,)])/g,
];

// The parenthesis is what makes it a statement. Without it, the sentence
// "no CREATE TABLE for '...'" in a test records a table named `for`.
const CREATE_TABLE = /CREATE TABLE (?:IF NOT EXISTS )?([a-z_][a-z0-9_]*)\s*\(/gi;

/**
 * Table name → owning package name, from every `CREATE TABLE` in the package.
 *
 * `_substrat_*` tables are deliberately NOT recorded. They are the kernel's
 * spine: writes are R4's business, and READS are legal and expected (timelines
 * are projections over the outbox — CLAUDE.md). Recording them as owned would
 * make R5 fire on a documented-legal pattern.
 */
function collectTables(file: string, owner: string, tableOwners: Map<string, string>): void {
  const source = readFileSync(file, 'utf8');
  // The pattern is module-level, so a previous file's lastIndex would skip this one.
  CREATE_TABLE.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = CREATE_TABLE.exec(source)); ) {
    const table = m[1];
    if (!table || table.startsWith('_substrat_')) continue;
    if (!tableOwners.has(table)) tableOwners.set(table, owner);
  }
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

function checkForeignTables(
  rel: string,
  source: string,
  owner: string,
  tableOwners: Map<string, string>,
  out: Violation[],
): void {
  const lines = source.split('\n');
  let allowed = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.includes('boundary-lint-allow R5')) allowed = true;
    else if (line.includes('boundary-lint-end R5')) allowed = false;
    if (allowed) continue;
    for (const [table, tableOwner] of tableOwners) {
      if (tableOwner === owner) continue;
      if (new RegExp(`\\b${table}\\b`).test(line)) {
        out.push({
          file: rel,
          line: i + 1,
          rule: 'R5',
          message: `tables private — references '${table}' owned by ${tableOwner} (use its in-scope functions)`,
        });
      }
    }
  }
}

/**
 * R6 — module code has no clock (#812).
 *
 * Argless `new Date()` and `Date.now()` only. `new Date(row.created_at)` and
 * `Date.parse(x)` are reading a value somebody already stamped, which is
 * ordinary data handling; the ban is on ORIGINATING a timestamp, because that
 * is the act the host has to own for a frozen clock or a replay to mean
 * anything.
 *
 * Comment lines are skipped. This file's own header names both spellings, and a
 * rule that cannot be described in a comment without firing on the description
 * is a rule people delete.
 */
const WALL_CLOCK = /\bnew\s+Date\s*\(\s*\)|\bDate\s*\.\s*now\s*\(\s*\)/;

function checkClock(rel: string, source: string, out: Violation[]): void {
  const lines = source.split('\n');
  let inBlockComment = false;
  let allowed = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (line.includes('boundary-lint-allow R6')) allowed = true;
    else if (line.includes('boundary-lint-end R6')) allowed = false;
    if (allowed) continue;
    if (inBlockComment) {
      if (trimmed.includes('*/')) inBlockComment = false;
      continue;
    }
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlockComment = true;
      continue;
    }
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    const m = WALL_CLOCK.exec(line);
    if (m) {
      out.push({
        file: rel,
        line: i + 1,
        rule: 'R6',
        message: `no clock — module code reads the wall clock ('${m[0]}'); use ctx.now()`,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// R7 — catching an engine error outside ctx.atomic (#786)
//
// The scanner the header's parser decision commits to. Everything below works on
// a MASKED copy of the source: same length, same line breaks, same offsets, with
// comments, string bodies and regex literals blanked to spaces. After that pass,
// every `{`, `}`, `(` and `)` left in the text is real syntax, so brace matching
// is exact and a regex cannot be fooled by a brace inside a string.
// ---------------------------------------------------------------------------

const ENGINE_SCOPE = '@substrat-run/engine-';

/** A `/` here starts a regex, not a division — decided from what precedes it. */
const REGEX_AFTER_KEYWORD = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'case', 'do', 'else', 'yield',
  'await', 'delete', 'void', 'throw', 'new',
]);

function regexAllowed(masked: string[], at: number): boolean {
  let i = at - 1;
  while (i >= 0 && /\s/.test(masked[i] ?? '')) i--;
  if (i < 0) return true;
  const c = masked[i]!;
  // Quotes survive masking (only their bodies are blanked), so they count as
  // operands here too — `'a'.length / 2` must not read as a regex.
  if (/[\w$)\]'"`]/.test(c)) {
    // An identifier or a closing bracket: division — unless the identifier is a
    // keyword that cannot be followed by one (`return /x/.test(s)`).
    let j = i;
    while (j >= 0 && /[\w$]/.test(masked[j] ?? '')) j--;
    return REGEX_AFTER_KEYWORD.has(masked.slice(j + 1, i + 1).join(''));
  }
  return true;
}

/**
 * Comments, string bodies and regex literals blanked; offsets and newlines kept.
 *
 * **Exported**, and the offsets are why: a caller that needs a literal's TEXT — the CLI's
 * unserved-UI preflight reads import specifiers this way (#1209) — finds the quotes standing
 * in the masked copy at the same offsets they occupy in the original, and slices the text
 * back out of the original there. That keeps one scanner in the repo rather than two that
 * must agree about regex-versus-division.
 *
 * Template literals keep their `${…}` expressions — an engine call can live in
 * one, and the braces are balanced either way — and blank only the literal text
 * between them, which is where a stray `{` or quote would otherwise come from.
 *
 * `{ literals: false }` blanks the COMMENTS only and leaves every string body
 * standing. That is what R8 needs: SQL lives in string literals, so blanking
 * them would blank the only text the rule looks at, while the prose warning
 * against `SELECT *` lives in the docblock right above it and must not fire the
 * rule that the prose describes. The scanner still walks strings, template
 * literals and regexes the same way — it has to, or a `//` inside a string would
 * read as a comment — it just does not erase them.
 */
export function maskSource(src: string, opts: { literals?: boolean } = {}): string {
  const maskLiterals = opts.literals !== false;
  const out = src.split('');
  const n = src.length;
  const blank = (from: number, to: number): void => {
    for (let k = Math.max(from, 0); k < to && k < n; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  // Template-literal nesting: each entry is the `${` depth inside that template.
  const templates: number[] = [];
  let i = 0;
  while (i < n) {
    const c = src[i]!;
    const next = src[i + 1];

    if (templates.length > 0 && templates[templates.length - 1] === 0) {
      // Inside the literal text of a template — blank until `${`, `` ` `` or an escape.
      if (c === '\\') { if (maskLiterals) blank(i, i + 2); i += 2; continue; }
      if (c === '`') { templates.pop(); i++; continue; }
      if (c === '$' && next === '{') { templates[templates.length - 1] = 1; i += 2; continue; }
      if (maskLiterals) blank(i, i + 1);
      i++;
      continue;
    }

    if (c === '/' && next === '/') {
      let j = i;
      while (j < n && src[j] !== '\n') j++;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      const j = end < 0 ? n : end + 2;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === c || src[j] === '\n') break;
        j++;
      }
      if (maskLiterals) blank(i + 1, j);
      i = j + 1;
      continue;
    }
    if (c === '`') {
      templates.push(0);
      i++;
      continue;
    }
    if (c === '/' && regexAllowed(out, i)) {
      let j = i + 1;
      let inClass = false;
      while (j < n) {
        const d = src[j]!;
        if (d === '\\') { j += 2; continue; }
        if (d === '\n') break;
        if (d === '[') inClass = true;
        else if (d === ']') inClass = false;
        else if (d === '/' && !inClass) break;
        j++;
      }
      if (j < n && src[j] === '/') {
        if (maskLiterals) blank(i + 1, j);
        i = j + 1;
        continue;
      }
      // Unterminated — it was a division after all.
    }
    // Inside a `${…}` expression: count its braces, so that reaching zero hands
    // the next character back to the literal-text branch at the top.
    if (templates.length > 0) {
      if (c === '{') templates[templates.length - 1]! += 1;
      else if (c === '}') templates[templates.length - 1]! -= 1;
    }
    i++;
  }
  return out.join('');
}

interface EngineBindings {
  /** Local names bound to an engine's value exports. */
  names: Set<string>;
  /** Local names bound to `import * as ns` of an engine. */
  namespaces: Set<string>;
}

const IMPORT_CLAUSE =
  /(?:^|[\n;])[ \t]*import\s+([^'"]*?)\s*from\s*['"]([^'"]+)['"]/g;

/**
 * Which local identifiers in this file call into an engine.
 *
 * Aliases (`import { completeWorkOrder as finish }`) resolve to the LOCAL name —
 * that is the one appearing at the call site. Type-only imports are skipped in
 * both spellings (`import type { … }` and an inline `type Foo` specifier): a
 * type never throws.
 */
function engineBindings(source: string): EngineBindings {
  const names = new Set<string>();
  const namespaces = new Set<string>();
  IMPORT_CLAUSE.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = IMPORT_CLAUSE.exec(source)); ) {
    const spec = m[2] ?? '';
    if (!spec.startsWith(ENGINE_SCOPE)) continue;
    let clause = (m[1] ?? '').trim();
    if (/^type\b/.test(clause)) continue;

    const ns = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(clause);
    if (ns?.[1]) namespaces.add(ns[1]);

    const braced = /\{([\s\S]*)\}/.exec(clause);
    if (braced?.[1] !== undefined) {
      for (const raw of braced[1].split(',')) {
        const part = raw.trim();
        if (!part || /^type\b/.test(part)) continue;
        const alias = /\bas\s+([A-Za-z_$][\w$]*)\s*$/.exec(part);
        const local = alias?.[1] ?? part.split(/\s+/)[0];
        if (local && /^[A-Za-z_$][\w$]*$/.test(local)) names.add(local);
      }
      clause = clause.replace(/\{[\s\S]*\}/, '');
    }

    // Whatever is left of the clause is a default import.
    const def = clause.replace(/\*\s*as\s+[A-Za-z_$][\w$]*/, '').split(',')[0]?.trim();
    if (def && /^[A-Za-z_$][\w$]*$/.test(def) && def !== 'type') names.add(def);
  }
  return { names, namespaces };
}

/** Index of the delimiter closing the one at `open`, or -1. */
function matchDelim(masked: string, open: number, openCh: string, closeCh: string): number {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    const c = masked[i];
    if (c === openCh) depth += 1;
    else if (c === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function isWord(masked: string, at: number, word: string): boolean {
  if (!masked.startsWith(word, at)) return false;
  const before = masked[at - 1];
  const after = masked[at + word.length];
  return !(before && /[\w$.]/.test(before)) && !(after && /[\w$]/.test(after));
}

/**
 * The argument spans of every `ctx.atomic(…)` — the regions in which catching an
 * engine error is legal.
 *
 * Matched on the CALL, not on `ctx`: `atomic` may be reached through a local
 * alias or destructured off the context (`const { atomic } = ctx`), and both
 * spellings mean the same boundary. Matching any `atomic(` over-exempts a
 * same-named local function, which is the direction this rule errs in on
 * purpose.
 */
function atomicRegions(masked: string): Array<[number, number]> {
  const regions: Array<[number, number]> = [];
  const re = /(?:^|[^\w$])(?:[A-Za-z_$][\w$]*\s*\.\s*)?atomic\s*\(/g;
  for (let m: RegExpExecArray | null; (m = re.exec(masked)); ) {
    const open = m.index + m[0].length - 1;
    const close = matchDelim(masked, open, '(', ')');
    if (close > 0) regions.push([open, close]);
    re.lastIndex = open + 1;
  }
  return regions;
}

/** The first engine call in [start, end) that no `ctx.atomic` covers. */
function unguardedEngineCall(
  masked: string,
  start: number,
  end: number,
  bindings: EngineBindings,
  regions: Array<[number, number]>,
): { name: string; offset: number } | undefined {
  const region = masked.slice(start, end);
  const hits: Array<{ name: string; offset: number }> = [];

  // Group 3, where the pattern has one, is the MEMBER of a namespace call. The
  // message quotes what the developer wrote and suggests wrapping it, so a
  // namespace hit has to report `wo.completeWorkOrder` — reporting the binding
  // alone names something un-callable and suggests `ctx.atomic(() => wo(…))`,
  // which is not valid code and does not locate the call either.
  const push = (re: RegExp, binding: string): void => {
    re.lastIndex = 0;
    for (let m: RegExpExecArray | null; (m = re.exec(region)); ) {
      // `new SlotUnavailable(…)` constructs an error; it never writes rows.
      if (m[2]) continue;
      hits.push({
        name: m[3] ? `${binding}.${m[3]}` : binding,
        offset: start + m.index + (m[1]?.length ?? 0),
      });
    }
  };

  // Optional-call syntax is the same call. `completeWorkOrder?.(ctx, x)` writes
  // the same rows as `completeWorkOrder(ctx, x)` and throws the same error, so
  // `?.` before the argument list — and, for a namespace, in place of the member
  // dot — is matched rather than left as a spelling that walks past the rule.
  //
  // Interpolated only with identifiers this file validated against
  // /^[A-Za-z_$][\w$]*$/ — no metacharacters reach the pattern, and it has no
  // nested quantifier to back off through.
  for (const name of bindings.names) {
    push(new RegExp(`(^|[^.\\w$])(new\\s+)?${name}\\s*(?:\\?\\.)?\\s*\\(`, 'g'), name);
  }
  for (const ns of bindings.namespaces) {
    push(
      new RegExp(
        `(^|[^.\\w$])(new\\s+)?${ns}\\s*\\??\\.\\s*([A-Za-z_$][\\w$]*)\\s*(?:\\?\\.)?\\s*\\(`,
        'g',
      ),
      ns,
    );
  }

  hits.sort((a, b) => a.offset - b.offset);
  return hits.find((h) => !regions.some(([o, c]) => h.offset > o && h.offset < c));
}

/**
 * Does this catch block always rethrow?
 *
 * True when its LAST top-level statement is a `throw` — `catch (e) { log(e);
 * throw e }`, the most common legitimate shape. The operation still fails, the
 * whole transaction rolls back, and nobody is left holding partial writes.
 * Rethrowing a wrapped error counts for the same reason.
 *
 * A `throw` inside an `if` BLOCK does not, because it is not the last top-level
 * statement and the catch runs on past it — `catch (e) { if (fatal(e)) { throw e
 * } return null }` has a path that swallows, and that path is the bug. The
 * UNBRACED spelling of the same intent, `catch (e) { if (rare) throw e; }`, is
 * at top level and does count: the known under-fire named in this file's header,
 * kept because tightening it means parsing the `if` rather than the block.
 */
function rethrows(masked: string, start: number, end: number): boolean {
  let depth = 0;
  let lastThrow = -1;
  for (let i = start; i < end; i++) {
    const c = masked[i]!;
    if (c === '{' || c === '(' || c === '[') depth += 1;
    else if (c === '}' || c === ')' || c === ']') depth -= 1;
    else if (depth === 0 && isWord(masked, i, 'throw')) {
      lastThrow = i;
      i += 4;
    }
  }
  if (lastThrow < 0) return false;

  // Everything after that statement must be blank, or the catch resumes.
  let depth2 = 0;
  let i = lastThrow + 'throw'.length;
  for (; i < end; i++) {
    const c = masked[i]!;
    if (c === '{' || c === '(' || c === '[') depth2 += 1;
    else if (c === '}' || c === ')' || c === ']') depth2 -= 1;
    else if (depth2 === 0 && (c === ';' || c === '\n')) {
      i += 1;
      break;
    }
  }
  return masked.slice(i, end).trim() === '';
}

function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i++) if (source[i] === '\n') line += 1;
  return line;
}

function checkEngineCatch(rel: string, source: string, out: Violation[]): void {
  if (!source.includes(ENGINE_SCOPE) || !source.includes('try')) return;
  const bindings = engineBindings(source);
  if (bindings.names.size === 0 && bindings.namespaces.size === 0) return;

  const masked = maskSource(source);
  const regions = atomicRegions(masked);
  const tries = /(?:^|[^\w$.])try\s*\{/g;

  for (let m: RegExpExecArray | null; (m = tries.exec(masked)); ) {
    const open = m.index + m[0].length - 1;
    const close = matchDelim(masked, open, '{', '}');
    tries.lastIndex = open + 1;
    if (close < 0) continue;

    // `try`/`finally` swallows nothing — question 2, confirmed.
    let after = close + 1;
    while (after < masked.length && /\s/.test(masked[after] ?? '')) after += 1;
    if (!isWord(masked, after, 'catch')) continue;

    // Step over the binding first: `catch ({ message })` is legal, and its brace
    // is not the block's.
    let bodyFrom = after + 'catch'.length;
    while (bodyFrom < masked.length && /\s/.test(masked[bodyFrom] ?? '')) bodyFrom += 1;
    if (masked[bodyFrom] === '(') {
      const paramEnd = matchDelim(masked, bodyFrom, '(', ')');
      if (paramEnd < 0) continue;
      bodyFrom = paramEnd + 1;
    }
    const catchOpen = masked.indexOf('{', bodyFrom);
    if (catchOpen < 0) continue;
    const catchClose = matchDelim(masked, catchOpen, '{', '}');
    if (catchClose < 0) continue;
    if (rethrows(masked, catchOpen + 1, catchClose)) continue;

    const call = unguardedEngineCall(masked, open + 1, close, bindings, regions);
    if (!call) continue;

    out.push({
      file: rel,
      line: lineAt(source, call.offset),
      rule: 'R7',
      message:
        `published-module error caught outside ctx.atomic — '${call.name}' is called in a try whose ` +
        `catch (line ${lineAt(source, after)}) swallows it, leaving the module's partial writes ` +
        `to commit. Wrap the call: await ctx.atomic(() => ${call.name}(…))`,
    });
  }
}

// ---------------------------------------------------------------------------
// R8 — `SELECT *` in an engine (#970)
// ---------------------------------------------------------------------------

/**
 * `SELECT *`, `SELECT DISTINCT *` and the qualified `SELECT t.*` — every
 * spelling that hands back whatever columns the table happens to have today.
 *
 * `SELECT COUNT(*)` and `SELECT max(*)` do not match: after `SELECT` comes an
 * identifier followed by `(`, not a star, and a count returns a number rather
 * than a row shape. `\s` spans newlines, so the formatted
 * `SELECT\n  *\n  FROM …` is caught too and anchors on the `SELECT`.
 */
const SELECT_STAR = /\bselect\s+(?:distinct\s+)?(?:[A-Za-z_][\w$]*\s*\.\s*)?\*/gi;

/**
 * Does this line carry `marker` as a DIRECTIVE — in a comment, where a reviewer
 * reads it — rather than as data?
 *
 * An opt-out is a statement to the next human, so `const help = 'write
 * boundary-lint-allow R8 above it'` must not open one. Decided by position
 * against the comment-stripped line, which is the same length and offsets as the
 * original: text a comment held is blank there, text a string held is not. R5
 * and R6 still scan the raw line, because neither builds a stripped copy —
 * tightening them is a change to those rules with their own fixtures.
 */
function marks(line: string, stripped: string, marker: string): boolean {
  for (let at = line.indexOf(marker); at >= 0; at = line.indexOf(marker, at + 1)) {
    if (stripped.slice(at, at + marker.length).trim() === '') return true;
  }
  return false;
}

/**
 * The lines inside a `boundary-lint-allow <rule>` … `boundary-lint-end <rule>` block, read as
 * directives (`marks`) from the comment-stripped copy.
 */
function allowedLines(lines: string[], strippedLines: string[], rule: string): Set<number> {
  const allowed = new Set<number>();
  let on = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const bare = strippedLines[i] ?? '';
    if (marks(line, bare, `boundary-lint-allow ${rule}`)) on = true;
    else if (marks(line, bare, `boundary-lint-end ${rule}`)) on = false;
    if (on) allowed.add(i + 1);
  }
  return allowed;
}

/**
 * R8 — an engine read names its columns.
 *
 * The counterpart to #771's runtime seam: `returns(schema, surface, value)`
 * parses on the way out, and `columnsOf(schema)` is what the SELECT should list,
 * so the published shape is the schema's rather than the table's. A star defeats
 * both — the parse sees whatever the physical row holds, and a column that moved
 * between two engine versions reaches a vertical's screen as wrong data instead
 * of a throw.
 *
 * Runs on a COMMENT-STRIPPED copy with the strings intact (`maskSource(source,
 * { literals: false })`), for the reason that function's docblock gives: every
 * engine in this repo warns against `SELECT *` in prose sitting directly above
 * the read it is warning about, and a rule that fires on its own description is
 * a rule people delete. Offsets survive masking, so the reported line is the
 * line in the original file.
 */
function checkSelectStar(rel: string, source: string, out: Violation[]): void {
  if (!/select/i.test(source)) return;

  const stripped = maskSource(source, { literals: false });
  const allowed = allowedLines(source.split('\n'), stripped.split('\n'), 'R8');

  SELECT_STAR.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = SELECT_STAR.exec(stripped)); ) {
    const line = lineAt(source, m.index);
    if (allowed.has(line)) continue;
    out.push({
      file: rel,
      line,
      rule: 'R8',
      message:
        `star read in a published module — '${m[0].replace(/\s+/g, ' ')}' publishes whatever columns the ` +
        `table currently holds, so a moved column reaches an app as wrong data rather than a ` +
        `throw. Name the columns (columnsOf(schema)) and return through returns(schema, …)`,
    });
  }
}

/** R9 (#1706): the local peer broker, and the only files it may be imported from. */
const LOCAL_PEER_BROKER = '@substrat-run/adapter-sqlite/vertical-broker';
const NODE_HARNESS = new Set(['server.ts', 'seed.ts']);

/**
 * R9 — a file that is not a node harness never imports the local peer broker (#1706). Read
 * over EVERY walked file, harness included: the file it exists to catch is `worker.ts`, which
 * is harness, and a deployed entry that could build a broker would be a caller vouching for
 * itself. Tests live outside `src` and are never walked, so they need no exemption.
 */
function checkLocalBroker(file: string, rel: string, inPkg: string, out: Violation[]): void {
  // The package-relative PATH, not the basename: `src/jobs/server.ts` is not a composition
  // root, and exempting it by name would have exempted any file somebody called `server.ts`.
  // Same comparison the harness list itself uses (`harness.has(inPkg)` in `lint`).
  if (NODE_HARNESS.has(inPkg)) return;
  const source = readFileSync(file, 'utf8');
  if (!importsOf(source).includes(LOCAL_PEER_BROKER)) return;
  out.push({
    file: rel,
    rule: 'R9',
    message:
      `local peer broker — '${LOCAL_PEER_BROKER}' asserts the calling app in-process, which is ` +
      'sound only in a test, server.ts or seed.ts. A deployed entry reaches another app through ' +
      'the platform, which says who is calling (#1706)',
  });
}

// ---------------------------------------------------------------------------
// R11 — a registration's handler map is never cast (#1835)
// ---------------------------------------------------------------------------

/**
 * The end of the expression starting at `from` in masked source: the first `,`, `)`, `]` or
 * `}` at depth zero. Literals are blank in the masked copy, so no bracket inside one counts.
 */
function expressionEnd(masked: string, from: number): number {
  let depth = 0;
  for (let i = from; i < masked.length; i++) {
    const c = masked[i]!;
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return i;
      depth--;
    } else if (c === ',' && depth === 0) return i;
  }
  return masked.length;
}

/** The index just past the `>` closing the `<` at `open`, counting nested angle brackets. */
function angleEnd(e: string, open: number): number {
  let depth = 0;
  for (let i = open; i < e.length; i++) {
    if (e[i] === '<') depth++;
    else if (e[i] === '>' && e[i - 1] !== '=' && --depth === 0) return i + 1;
  }
  return -1;
}

/** `e` with every top-level `(…)`, `[…]` and `{…}` blanked, so a test sees only its own level. */
function topLevel(e: string): string {
  let depth = 0;
  let out = '';
  for (const c of e) {
    if (c === '(' || c === '[' || c === '{') depth++;
    out += depth === 0 ? c : ' ';
    if ((c === ')' || c === ']' || c === '}') && depth > 0) depth--;
  }
  return out;
}

/**
 * Does this expression assert its type at its top level — `x as T`, `(x as T)`, or the
 * angle-bracket `<T>x`? A generic arrow (`<T>(a: T) => …`) starts the same way and is not one.
 */
function castAtTop(expr: string): boolean {
  let e = expr.trim();
  while (e.startsWith('(') && expressionEnd(e, 1) === e.length - 1) e = e.slice(1, -1).trim();
  if (e.startsWith('<')) {
    const end = angleEnd(e, 0);
    if (end > 0 && !topLevel(e.slice(end)).includes('=>')) return true;
  }
  const flat = topLevel(e);
  for (let i = 0; i < flat.length; i++) if (isWord(flat, i, 'as')) return true;
  return false;
}

/**
 * `const NAME = …` / `let` / `var` in this file: where its initializer starts, or -1. `$` is an
 * identifier character and a regex anchor, so the name is escaped, and its edges are judged by
 * identifier characters rather than `\b` (which sees no boundary between `$` and a space).
 */
function initializerOf(masked: string, name: string): number {
  const literal = name.replace(/[$.*+?^()[\]{}|\\]/g, '\\$&');
  const decl = new RegExp(`(?<![\\w$])(?:const|let|var)\\s+${literal}(?![\\w$])\\s*(?::[^=;]*)?=(?!=)`, 'g');
  const m = decl.exec(masked);
  return m ? m.index + m[0].length : -1;
}

/**
 * The expression a handler map is, one hop through a local name: `operations: OPERATIONS` and the
 * shorthand `operations,` are judged by what `OPERATIONS` / `operations` was initialised with.
 */
function resolved(masked: string, expr: string): string {
  const name = expr.trim();
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return expr;
  const at = initializerOf(masked, name);
  return at < 0 ? expr : masked.slice(at, expressionEnd(masked, at));
}

/**
 * The end of one object-literal entry: the next top-level `,`, where a comma inside a type's angle
 * brackets (`<OperationHandler<never, unknown>>fn`, `<T,>(…) =>`) does not count. A `<` opens one
 * when it starts the value or follows a name, a `:`, a `,` or another `<`; a comparison inside a
 * handler sits in its own parentheses or braces and never reaches this level.
 */
function entryEnd(masked: string, from: number, close: number): number {
  let depth = 0;
  let angle = 0;
  let prev = '';
  for (let i = from; i < close; i++) {
    const c = masked[i]!;
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 && c === '<' && (prev === '' || /[\w$:,<]/.test(prev))) angle++;
    else if (depth === 0 && c === '>' && angle > 0 && prev !== '=') angle--;
    else if (depth === 0 && angle === 0 && c === ',') return i;
    if (c.trim() !== '') prev = c;
  }
  return close;
}

/** The top-level entries of an object literal `{ … }` in masked source: each value and where it starts. */
function entryValues(masked: string, open: number): { at: number; value: string }[] {
  const close = matchDelim(masked, open, '{', '}');
  const out: { at: number; value: string }[] = [];
  for (let at = open + 1; at < close; ) {
    const end = entryEnd(masked, at, close);
    const entry = masked.slice(at, end);
    const lead = entry.length - entry.trimStart().length;
    const body = entry.trim();
    if (body.startsWith('...')) out.push({ at: at + lead, value: body.slice(3) });
    else {
      const colon = topLevel(body).indexOf(':');
      if (colon > 0) out.push({ at: at + lead + colon + 1, value: body.slice(colon + 1) });
    }
    at = end + 1;
  }
  return out;
}

/**
 * Where a handler map is handed over: the value of an `operations:` key or the shorthand
 * `operations`, the argument of the call `operationsFor(…)` returns, and the second argument of
 * `undeclaredOperations`.
 */
const HANDLER_MAP_SITES =
  /\boperations\s*:|(?<=[{,]\s*)\boperations(?=\s*[,}])|\boperationsFor\s*\(|\bundeclaredOperations\s*\(/g;

/** A cast whose target is the bound value itself — which nothing but the binder may make. */
const CAST_TO_BOUND =
  /\bas\s+(?:BoundOperations\b|ModuleRegistration\s*(?:<[^>]*>)?\s*\[\s*['"]operations['"]\s*\])|<\s*(?:BoundOperations\b[^>]*|ModuleRegistration\s*(?:<[^>]*>)?\s*\[\s*['"]operations['"]\s*\])\s*>/g;

const BIND_INSTEAD =
  'Bind with operationsFor(declaration)(handlers), or undeclaredOperations(reason, handlers) for a module ' +
  'with no declared surface';

/**
 * R11 — the handler map reaches the registration as the binder made it.
 *
 * The type refuses a missing, extra or mistyped entry and one erased with `as never`, `as any` or
 * an `any` signature, because it can see each entry. Three spellings it cannot see are this rule:
 *
 * - a cast of the WHOLE map, at an `operations:` key, the shorthand `operations`, a binder's handler
 *   argument, or the initializer of the local name any of those hands over;
 * - a cast on one ENTRY of the object handed to a binder — `as` or `<T>` — which the deleted
 *   `lint:module-inputs` refused too, and which the type sees only when it erases to `any`;
 * - a cast TO `BoundOperations` or `ModuleRegistration['operations']`, anywhere in module code.
 *
 * Read over the masked source, so a cast in a comment or a string is not one; the third reads the
 * comment-stripped copy, since `['operations']` is a string literal.
 *
 * **Deliberately out of reach** (#2155 review), because each is a deliberate act rather than
 * drift, and following it would need the type checker this rule does not carry:
 *
 * - a name TWO hops away — `const A = X as never; const B = A; operations: B` — since one hop is
 *   what the shorthand and a named map need, and a chain of renames is not written by accident;
 * - a value that is `any` with no cast in sight — `function forge(): any { … }`, then
 *   `operations: forge()` — since there is no assertion for a text rule to see.
 *
 * Both still meet the adapters' run-time check, which refuses any value the binder did not make.
 */
function checkHandlerMapCast(rel: string, source: string, out: Violation[]): void {
  if (!/\boperations(?:For)?\b|\bundeclaredOperations\b|\bBoundOperations\b/.test(source)) return;
  const masked = maskSource(source);
  const stripped = maskSource(source, { literals: false });
  let allowed: Set<number> | undefined;
  const reported = new Set<number>(); // one finding per line: a cast to BoundOperations at the key is one cast
  const report = (offset: number, message: string): void => {
    const line = lineAt(source, offset);
    allowed ??= allowedLines(source.split('\n'), stripped.split('\n'), 'R11');
    if (allowed.has(line) || reported.has(line)) return;
    reported.add(line);
    out.push({ file: rel, line, rule: 'R11', message });
  };

  HANDLER_MAP_SITES.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = HANDLER_MAP_SITES.exec(masked)); ) {
    let from = m.index + m[0].length;
    const binder = m[0].startsWith('operationsFor') || m[0].startsWith('undeclaredOperations');
    if (m[0].startsWith('operationsFor')) {
      // `operationsFor(declaration)(handlers)` — skip the declaration, judge the handlers.
      const close = expressionEnd(masked, from);
      const next = /\s*\(/y;
      next.lastIndex = close + 1;
      if (masked[close] !== ')' || !next.test(masked)) continue;
      from = next.lastIndex;
    } else if (m[0].startsWith('undeclaredOperations')) {
      const reasonEnd = expressionEnd(masked, from);
      if (masked[reasonEnd] !== ',') continue;
      from = reasonEnd + 1;
    }
    const written = m[0].endsWith(':') || binder ? masked.slice(from, expressionEnd(masked, from)) : 'operations';
    const expr = resolved(masked, written);
    if (castAtTop(expr) || (expr !== written && castAtTop(written))) {
      report(m.index, `cast handler map — a cast of the whole map erases the join between the handlers and the declaration, which the binder exists to keep. ${BIND_INSTEAD}`);
      continue;
    }
    if (!binder) continue;
    // The object handed to a binder, written here or one hop away: each entry as written.
    const literalAt = expr === written ? from + (written.length - written.trimStart().length) : initializerOf(masked, written.trim());
    const open = literalAt < 0 ? -1 : masked.indexOf('{', literalAt);
    if (open < 0 || masked.slice(literalAt, open).trim() !== '') continue;
    for (const entry of entryValues(masked, open)) {
      if (castAtTop(entry.value)) {
        report(entry.at, 'cast handler entry — an assertion on one handler throws away the type the binder holds it to; type the handler itself, or drop the cast (any handler fits OperationHandler<never, unknown> without one)');
      }
    }
  }

  CAST_TO_BOUND.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = CAST_TO_BOUND.exec(stripped)); ) {
    report(m.index, `cast to the bound value — a BoundOperations is what the binder makes, never something asserted. ${BIND_INSTEAD}`);
  }
}

// ---------------------------------------------------------------------------
// R12 — a list is one parameter, not one per value (#2248)
// ---------------------------------------------------------------------------

/**
 * Where a list is written into a statement from code: `IN (` (or `NOT IN (`) inside a template,
 * then only placeholders, commas and space up to a `${` (so `IN (?, ${…})` and `IN (?${…})` count,
 * and a subquery `IN (SELECT … ${…})` does not); or `IN (` closing a string a `+` continues.
 */
const IN_LIST_OPEN = /\bIN\s*\([\s?,\d]*\$\{|\bIN\s*\(\s*(['"`])\s*\+/gi;

/**
 * A literal that is a placeholder: `'?'`, `"?"`, `` `?` ``, the `'?, '` / `',?'` of a repeat, and the
 * numbered `` `?${i + 1}` ``.
 */
const PLACEHOLDER_LITERAL = /(['"`])\s*,?\s*\?\s*,?\s*\1|`\s*,?\s*\?(?=\$\{)/g;

/** A name in masked code that is not a property: `ids`, `marks`, `Q` — never the `map` of `.map`. */
const NAME = /(?<![\w$.])[A-Za-z_$][\w$]*/g;

/** How many names deep a list is followed — `p = q.join(',')`, `q = ids.map(() => Q)`, `Q = '?'`. */
const NAME_HOPS = 3;

/**
 * Does `stripped[from, to)` hold a placeholder literal? The `?` must be a string's body — blank in
 * the masked copy — or `x === 'a' ? 'b' : 'c'` would read as the literal `' ? '`.
 */
function holdsPlaceholder(masked: string, stripped: string, from: number, to: number): boolean {
  const text = stripped.slice(from, to);
  PLACEHOLDER_LITERAL.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = PLACEHOLDER_LITERAL.exec(text)); ) {
    if (masked[from + m.index + m[0].indexOf('?')] === ' ') return true;
    PLACEHOLDER_LITERAL.lastIndex = m.index + 1;
  }
  return false;
}

/**
 * A line ending in one of these goes on to the next: `x =`, `a +`, `f(`, `=>`, `cond ?`, `a >`.
 * Not a bare `!` or `>`: in TypeScript they close `m.get(k)!` and `Array<string>`, which end a line.
 */
const CONTINUES_AFTER = /(?:[-+*/%=&|^?:,.([{<]|=>|\s>)\s*$/;
/** A line starting with one of these continues the one before: `.join(',')`, `+ ')'`, `?? x`. */
const CONTINUES_BEFORE = /^\s*[-+*/%=&|^?:,.)\]}]/;

/**
 * `expressionEnd`, which stops at a bracket or a comma, also stopped where the statement ends at
 * depth zero: a `;`, or a line break in code written without semicolons — unless the line breaks
 * mid-expression (it ends in an operator, or the next starts with one). A template literal's text
 * is one token, line breaks and all.
 */
function statementEnd(masked: string, from: number): number {
  const end = expressionEnd(masked, from);
  const open: string[] = []; // brackets and template texts this scan is inside
  for (let i = from; i < end; i++) {
    const c = masked[i]!;
    if (open.at(-1) === '`') {
      if (c === '`') open.pop();
      else if (c === '$' && masked[i + 1] === '{') open.push('${'), i++;
      continue;
    }
    if (c === '`') open.push('`');
    else if (c === '(' || c === '[' || c === '{') open.push(c);
    else if (c === ')' || c === ']' || c === '}') open.pop();
    else if (open.length === 0 && c === ';') return i;
    else if (open.length === 0 && c === '\n') {
      const before = masked.slice(masked.lastIndexOf('\n', i - 1) + 1, i);
      const next = masked.slice(i + 1).match(/^\s*([^\n]*)/)?.[1] ?? '';
      if (before.trim() !== '' && !CONTINUES_AFTER.test(before) && !CONTINUES_BEFORE.test(next)) return i;
    }
  }
  return end;
}

/** The `{…}` block that holds `at`, as `[open, close]`; the whole file when it is top level. */
function enclosingBlock(masked: string, at: number): [number, number] {
  for (let depth = 0, i = at - 1; i >= 0; i--) {
    const c = masked[i];
    if (c === '}') depth++;
    else if (c === '{' && depth-- === 0) return [i, matchDelim(masked, i, '{', '}')];
  }
  return [-1, masked.length];
}

/**
 * Parameter lists — `function f(a, b) {`, `(a, b) => …`, `a => …` — and the body each one scopes:
 * a block, or an arrow's expression up to its statement's end.
 */
const PARAMETER_LIST = /\(([^()]*)\)\s*(?::[^={;]*)?(=>|\{)|(?<![\w$.])([A-Za-z_$][\w$]*)\s*=>/g;

/** Is `name` a parameter of a function between `from` and `use` whose body holds `use`? */
function shadowed(masked: string, name: string, from: number, use: number): boolean {
  const word = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`);
  PARAMETER_LIST.lastIndex = from;
  for (let m: RegExpExecArray | null; (m = PARAMETER_LIST.exec(masked)) && m.index < use; ) {
    if (!word.test(m[1] ?? m[3] ?? '')) continue;
    if (m[1] !== undefined && /\b(?:if|for|while|switch)\s*$/.test(masked.slice(Math.max(0, m.index - 8), m.index))) continue; // a condition, not parameters
    let body = m.index + m[0].length;
    if (m[2] === '{') body -= 1;
    else while (/\s/.test(masked[body] ?? '')) body++;
    const close = masked[body] === '{' ? matchDelim(masked, body, '{', '}') : statementEnd(masked, body);
    if (body <= use && use < close) return true;
  }
  return false;
}

/**
 * What a name used at `use` stands for: the nearest `const`/`let`/`var` before the use whose
 * block holds it, its initializer up to the end of its statement — or, failing one, a
 * `function NAME(…) { … }` body in scope (hoisted, so it may come after). Null for a parameter,
 * an import, a global, or a name a parameter list in between shadows.
 */
function definitionOf(masked: string, name: string, use: number): [number, number] | null {
  const literal = name.replace(/[$.*+?^()[\]{}|\\]/g, '\\$&');
  const inScope = (at: number): boolean => {
    const [, close] = enclosingBlock(masked, at);
    return use < close && !shadowed(masked, name, at, use);
  };
  const decl = new RegExp(`(?<![\\w$])(?:const|let|var)\\s+${literal}(?![\\w$])\\s*(?::[^=;]*)?=(?!=)`, 'g');
  let found: [number, number] | null = null;
  for (let m: RegExpExecArray | null; (m = decl.exec(masked)) && m.index < use; ) {
    const at = m.index + m[0].length;
    if (inScope(m.index)) found = [at, statementEnd(masked, at)];
  }
  if (found) return found;
  const fn = new RegExp(`(?<![\\w$])function\\s*\\*?\\s*${literal}\\s*\\(`, 'g');
  for (let m: RegExpExecArray | null; (m = fn.exec(masked)); ) {
    if (!inScope(m.index)) continue;
    const params = matchDelim(masked, m.index + m[0].length - 1, '(', ')');
    const open = params < 0 ? -1 : masked.indexOf('{', params);
    const close = open < 0 ? -1 : matchDelim(masked, open, '{', '}');
    if (close >= 0) return [open, close];
  }
  return null;
}

/** Does this range build placeholders — itself, or through a name it uses, `NAME_HOPS` deep? */
function buildsPlaceholders(masked: string, stripped: string, from: number, to: number, seen: Set<number>, hops: number): boolean {
  if (holdsPlaceholder(masked, stripped, from, to)) return true;
  if (hops === 0) return false;
  for (const m of masked.slice(from, to).matchAll(NAME)) {
    const def = definitionOf(masked, m[0], from + m.index);
    if (!def || seen.has(def[0])) continue;
    seen.add(def[0]);
    if (buildsPlaceholders(masked, stripped, ...def, seen, hops - 1)) return true;
  }
  return false;
}

/**
 * Where a concatenated list ends: the string literal that closes it (`')'`, `") AND x = "`) at
 * depth zero — not the end of the statement, whose later `'?'` binds one fixed value.
 */
function concatenatedListEnd(masked: string, stripped: string, from: number, to: number): number {
  let depth = 0;
  for (let i = from; i < to; i++) {
    const c = masked[i]!;
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === "'" || c === '"' || c === '`') {
      const close = masked.indexOf(c, i + 1);
      if (close < 0) return to;
      if (depth === 0 && /^\s*\)/.test(stripped.slice(i + 1, close))) return i;
      i = close;
    }
  }
  return to;
}

/**
 * R12 — module code never builds `IN (?, ?, …)` one placeholder per value.
 *
 * A Durable Object refuses a statement binding over 100 parameters, so
 * `IN (${ids.map(() => '?').join(', ')})` passes every fixture that has a handful of rows and
 * fails the first hosted call whose list outgrew it — an adopter's 217-line proposal did, while
 * every local suite stayed green. The list is ONE JSON parameter instead: `IN ${list.sql}` with
 * `list = inList(values)` from `@substrat-run/contracts`, which reads it back with `json_each`.
 *
 * Fires where `IN (` (or `NOT IN (`) is followed by code: a template's `${` with nothing but
 * placeholders before it (`IN (${…})`, `IN (?, ${…})`, `IN (?${',?'.repeat(n - 1)})`), or a string ending in
 * `IN (` that a `+` continues. The masked copy proves each is real: the `${` or the closing quote
 * stands there, where one inside another string is blank. It fires when that code holds a placeholder literal
 * (`'?'`, `"?"`, `'?, '`, `',?'`, the numbered `` `?${i + 1}` ``) or uses a name — a `const`, or a
 * `function` in the same file — that does, up to `NAME_HOPS` names deep. A name resolves as the
 * code would: to the nearest declaration before the use whose block holds it, never to one a
 * parameter list in between shadows. A statement ends at its `;`, or at a line break that does not
 * continue the expression; a concatenated list ends at the literal that closes it (`')'`).
 *
 * Not fired: `VALUES (${…})`, whose width is the table's and fixed; `IN ${list.sql}`; a written-out
 * `IN (?, ?)`; a subquery `IN (SELECT … ${…})`; code with no placeholder literal in reach (a constant
 * list of SQL literals binds nothing); a ternary or `?.` / `??`, whose `?` is code, not a string.
 *
 * **Known blind spots**, stated so a clean run is not read as proof: a placeholder built by a
 * helper IMPORTED from another file; a chain of names deeper than `NAME_HOPS`; a list assembled by
 * mutation (`sql += '?, '` in a loop, `parts.push('?')`) rather than one expression; `IN (` and the
 * code joined by anything but `${` or `+` (`.concat`, an array `join` of SQL pieces). Following a
 * name is a heuristic read from the text, not a parse, and its remaining misreads — a `for` loop
 * variable, a parameter list holding parentheses (`(a = f(x)) =>`), destructuring (`const { Q } =`,
 * `const [Q] =`), `let Q;` with no initializer, a nested `function Q`, a return type such as
 * `Promise<{ … }>` whose `{` reads as a body, a `let` reassigned later — can make it fire only when
 * a placeholder constant of the same name exists in an enclosing scope; the allow block covers
 * them. `guardSqlLimits`
 * is the run-time check behind all of them on the node adapter. A list whose length is fixed and
 * short sits in a `boundary-lint-allow R12` … `boundary-lint-end R12` block, where a reviewer reads why.
 */
function checkPlaceholderList(rel: string, source: string, out: Violation[]): void {
  IN_LIST_OPEN.lastIndex = 0;
  if (!IN_LIST_OPEN.test(source)) return;
  const masked = maskSource(source);
  const stripped = maskSource(source, { literals: false });
  let allowed: Set<number> | undefined;

  IN_LIST_OPEN.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = IN_LIST_OPEN.exec(stripped)); ) {
    let from: number;
    let to: number;
    if (m[1] === undefined) {
      const open = m.index + m[0].length - 1; // the `{` of `${`
      if (masked.slice(open - 1, open + 1) !== '${') continue; // not a template's interpolation
      to = matchDelim(masked, open, '{', '}');
      if (to < 0) continue;
      from = open + 1;
    } else {
      const quote = m.index + m[0].lastIndexOf(m[1]);
      if (masked[quote] !== m[1]) continue; // the literal must close here
      from = m.index + m[0].length; // past the `+`
      to = concatenatedListEnd(masked, stripped, from, statementEnd(masked, from));
    }
    if (!buildsPlaceholders(masked, stripped, from, to, new Set(), NAME_HOPS)) continue;
    const line = lineAt(source, m.index);
    allowed ??= allowedLines(source.split('\n'), stripped.split('\n'), 'R12');
    if (allowed.has(line)) continue;
    out.push({
      file: rel,
      line,
      rule: 'R12',
      message:
        `parameter list — one '?' per value, and a Durable Object refuses the 101st. Bind the ` +
        `list as one parameter: 'IN \${list.sql}' with 'list = inList(values)' from ` +
        `@substrat-run/contracts (a fixed, short list: boundary-lint-allow R12 … boundary-lint-end R12)`,
    });
  }
}

// ---------------------------------------------------------------------------
// R13 — CSV is written by csvTable, never joined by hand (#3017's eval)
// ---------------------------------------------------------------------------

/**
 * The word CSV in code or a string, read across camelCase: `csv`, `CSV_HEADER`, `exportCsv`,
 * `'text/csv'`, `'crm/export-csv'` — never the `csV` that runs across `MetricsView`.
 */
const CSV_WORD = /(?<![A-Za-z])[cC]sv(?![a-z])|(?<=[a-z\d])Csv(?![a-z])|CSV/;

/** `.join(',')`, and `.join()`, whose separator is a comma. */
const JOIN_COMMA = /\.join\s*\(\s*(?:(['"`]),\1\s*)?\)/g;
/** A `','` on either side of a `+`. */
const PLUS_COMMA = /(['"`]),\1\s*\+|\+\s*(['"`]),\2/g;
/** `${a},${b}`: template text that is one comma between two values. */
const TEMPLATE_COMMA = /\},\$\{/g;

/** Is the comma join `stripped` matched at `m` code — not text inside a string? */
function joinsInCode(masked: string, re: RegExp, m: RegExpExecArray): boolean {
  if (re === TEMPLATE_COMMA) return masked.slice(m.index, m.index + 4) === '} ${';
  if (re === JOIN_COMMA) {
    if (masked[m.index] !== '.') return false;
    // `HEADER.join(',')` joins the author's own constant text, which carries no formula.
    return !/(?<![\w$.])[A-Z][A-Z\d_]*\s*$/.test(masked.slice(Math.max(0, m.index - 64), m.index));
  }
  const q = m[1] ? m.index : m.index + m[0].length - 3;
  const plus = m[1] ? m.index + m[0].length - 1 : m.index;
  return masked[plus] === '+' && masked.slice(q, q + 3) === `${m[1] ?? m[2]} ${m[1] ?? m[2]}`;
}

/** The `(` that opens the `)` at `close`, or -1. */
function openerOf(masked: string, close: number): number {
  for (let depth = 0, i = close; i >= 0; i--) {
    if (masked[i] === ')') depth++;
    else if (masked[i] === '(' && --depth === 0) return i;
  }
  return -1;
}

/**
 * Where the head of the function whose body is the block opening at `open` starts — its
 * parameter list, so a handler's key or a function's name on that line is read with it — or -1
 * when the block is not a function's body (an `if`/`for`/`while`/`switch`/`catch` block, an object
 * literal, a class).
 */
function functionHead(masked: string, open: number): number {
  const before = (to: number): string => masked.slice(Math.max(0, to - 400), to);
  const tail = before(open);
  const arrow = /=>\s*$/.exec(tail);
  const end = arrow ? open - tail.length + arrow.index : open;
  const head = before(end);
  const params = /\)\s*(?::[^{};=()]*)?$/.exec(head); // `) {`, `): Promise<Row[]> {`, `) =>`
  if (!params) return arrow ? end : -1;
  const opener = openerOf(masked, end - head.length + params.index);
  if (opener < 0) return arrow ? end : -1;
  const keyword = /(?<![\w$])(?:if|for|while|switch|catch|with|case)\s*$/;
  return !arrow && keyword.test(masked.slice(Math.max(0, opener - 12), opener)) ? -1 : opener;
}

/**
 * The outermost function holding `at`, from the start of the line its head is on to the end of
 * its body: an operation's handler or a top-level helper, never a callback inside one. The whole
 * file when `at` is in no function's block.
 */
function functionScope(masked: string, at: number): [number, number] {
  let scope: [number, number] = [0, masked.length];
  for (let [open, close] = enclosingBlock(masked, at); open >= 0; [open, close] = enclosingBlock(masked, open)) {
    const head = functionHead(masked, open);
    if (head >= 0) scope = [masked.lastIndexOf('\n', head) + 1, close < 0 ? masked.length : close];
  }
  return scope;
}

/**
 * Does this file use `csvTable` or `csvCell` from `@substrat-run/contracts` — named, aliased, or
 * through a namespace import — anywhere outside the import itself?
 */
function usesCsvHelper(source: string, masked: string): boolean {
  const uses: RegExp[] = [];
  const imports: Array<[number, number]> = [];
  const word = (name: string): string => `(?<![\\w$.])${name.replace(/\$/g, '\\$')}`;
  IMPORT_CLAUSE.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = IMPORT_CLAUSE.exec(source)); ) {
    const clause = (m[1] ?? '').trim();
    if (m[2] !== '@substrat-run/contracts' || /^type\b/.test(clause)) continue;
    imports.push([m.index, m.index + m[0].length]);
    const ns = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(clause)?.[1];
    if (ns) uses.push(new RegExp(`${word(ns)}\\s*\\.\\s*csv(?:Table|Cell)(?![\\w$])`, 'g'));
    for (const part of /\{([\s\S]*)\}/.exec(clause)?.[1]?.split(',') ?? []) {
      const [imported = '', local = imported] = part.trim().split(/\s+as\s+/);
      if ((imported === 'csvTable' || imported === 'csvCell') && /^[A-Za-z_$][\w$]*$/.test(local)) {
        uses.push(new RegExp(`${word(local)}(?![\\w$])`, 'g'));
      }
    }
  }
  return uses.some((re) => [...masked.matchAll(re)].some((u) => !imports.some(([a, b]) => u.index >= a && u.index < b)));
}

/**
 * R13 — module code never writes CSV by joining cells itself.
 *
 * Excel, LibreOffice and Google Sheets run a cell that starts with `=`, `+`, `-` or `@` as a
 * formula, so a contact named `=HYPERLINK("http://example.net","x")` reaches an exported file as
 * a working link — and quoting the cell per RFC 4180 does not stop it. In an eval of the builder
 * studio, five CRM-shaped builds out of five shipped a contact export that way (#3017). The cells
 * go through `csvCell` instead, and a file through `csvTable(header, rows)`, from
 * `@substrat-run/contracts`, which guards the first character and then quotes.
 *
 * Fires on a comma join — `.join(',')`, `.join()`, a `','` either side of a `+`, a template's
 * `${a},${b}` — inside a function that says CSV: the word in code or a string (`csv:`, `toCsv`,
 * `CSV_HEADER`, `'text/csv'`, an operation key like `'crm/export-csv'` on the line the handler
 * opens on), never in a comment. The function is the OUTERMOST one holding the join — the
 * operation's handler or a top-level helper — so a `rows.map((r) => r.join(','))` callback is
 * judged by the handler it sits in; a join in no function is judged by the file. A file that uses
 * `csvTable` or `csvCell` from `@substrat-run/contracts` anywhere is not judged: a join there is a
 * cell's own value (`tags.join(',')`), or rows of cells `csvCell` already guarded. A join of a
 * constant written in capitals (`HEADER.join(',')`) is the author's text and carries no formula.
 *
 * **Known blind spots**, so a clean run is not read as proof: a CSV the code never calls CSV (an
 * output named `text`, a helper named `rowsToText`); a delimiter other than a bare comma (`', '`,
 * `';'`, a tab); a delimiter held in a name (`.join(SEP)`); rows joined by mutation
 * (`line += cell + sep`); a file that uses the helper for one export and joins another by hand; and
 * code outside module code — `app/` builds its own file in the browser, which no rule here reads.
 * Over-reach: a function that handles CSV without writing one (an import that joins a value with
 * `','` for its error message) — the allow block covers it.
 */
function checkHandBuiltCsv(rel: string, source: string, out: Violation[]): void {
  if (!CSV_WORD.test(source)) return;
  const masked = maskSource(source);
  if (usesCsvHelper(source, masked)) return;
  const stripped = maskSource(source, { literals: false });
  let allowed: Set<number> | undefined;
  const reported = new Set<number>();
  for (const re of [JOIN_COMMA, PLUS_COMMA, TEMPLATE_COMMA]) {
    re.lastIndex = 0;
    for (let m: RegExpExecArray | null; (m = re.exec(stripped)); ) {
      if (!joinsInCode(masked, re, m)) continue;
      const [from, to] = functionScope(masked, m.index);
      if (!CSV_WORD.test(stripped.slice(from, to))) continue;
      const line = lineAt(source, m.index);
      allowed ??= allowedLines(source.split('\n'), stripped.split('\n'), 'R13');
      if (allowed.has(line) || reported.has(line)) continue;
      reported.add(line);
      out.push({
        file: rel,
        line,
        rule: 'R13',
        message:
          `hand-built CSV — a cell starting with =, +, - or @ runs as a formula when the file is ` +
          `opened in a spreadsheet, quoted or not. Write the file with csvTable(header, rows) from ` +
          `@substrat-run/contracts (a join that is not a CSV row: boundary-lint-allow R13 … boundary-lint-end R13)`,
      });
    }
  }
}

/** Splits at any of `separators` standing outside every bracket; `=>` is neither a `=` nor a `>`. */
function splitTop(text: string, separators: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '=' && text[i + 1] === '>') i++;
    else if ('([{<'.includes(c)) depth++;
    else if (')]}>'.includes(c)) depth--;
    else if (depth === 0 && separators.includes(c)) parts.push(text.slice(from, i)), (from = i + 1);
  }
  parts.push(text.slice(from));
  return parts;
}

/** Does this parameter or destructuring pattern bind the name `fetch`? `{ fetch: f }` binds `f`. */
function bindsFetch(pattern: string): boolean {
  const name = splitTop(pattern, ':=')[0]!
    .trim()
    .replace(/^(?:(?:public|private|protected|readonly)\s+)+|^\.{3}/, '')
    .replace(/\?$/, '');
  if (name.startsWith('{')) {
    return splitTop(name.slice(1, -1), ',').some((item) => {
      const [key, target] = splitTop(splitTop(item, '=')[0]!, ':');
      return bindsFetch(target ?? key!);
    });
  }
  if (name.startsWith('[')) return splitTop(name.slice(1, -1), ',').some(bindsFetch);
  return name === 'fetch';
}

/** An arrow's body from just after its `=>`: the block, or the expression up to its end. */
function arrowBody(masked: string, after: number): [number, number] {
  let at = after;
  while (/\s/.test(masked[at] ?? '')) at++;
  return [at, masked[at] === '{' ? matchDelim(masked, at, '{', '}') : statementEnd(masked, at)];
}

/** The body of the function whose parameter list closes at `close`; null when those were a call's arguments. */
function bodyAfterParameters(masked: string, close: number): [number, number] | null {
  let angle = 0;
  let before = ''; // the last character of the return type read so far, '' before any `:`
  for (let i = close + 1; i < masked.length; i++) {
    const c = masked[i]!;
    if (/\s/.test(c)) continue;
    if (c === '=' && masked[i + 1] === '>') {
      if (angle === 0) return arrowBody(masked, i + 2);
      i++;
    } else if (c === '{') {
      // `): { ok: boolean } {` — a brace where a type is still expected is a type literal.
      if (angle === 0 && !':|&'.includes(before || 'x')) return [i, matchDelim(masked, i, '{', '}')];
      i = matchDelim(masked, i, '{', '}');
    } else if (before === '' && c !== ':') return null;
    else if (c === '<') angle++;
    else if (c === '>') angle--;
    else if (c === '(' || c === '[') i = matchDelim(masked, i, c, c === '(' ? ')' : ']');
    else if (angle === 0 && ';,)]}='.includes(c)) return null;
    if (i < close) return null; // unbalanced
    before = c;
  }
  return null;
}

/** The runtime's global object, under any name it has. */
const GLOBAL_OBJECT = /^\(?\s*(?:globalThis|self|window)(?![\w$])/;

/**
 * R3 in a connector file: where it uses the GLOBAL `fetch`, as offsets.
 *
 * A connector is handed its `fetch` (`ctx.fetch`, or the `{ fetch }` a probe of a candidate
 * receives) and that one holds a secret to the hosts its field names. So `x.fetch` is admitted
 * for any `x` but the global object, and a bare `fetch` only where a parameter or a local
 * declaration binds that name. Everything else is the global one, and it is refused as a VALUE
 * too: `signIn(fetch, secret)` hands the helper the global, and the helper's own call looks fine.
 */
function globalFetchUses(masked: string): number[] {
  const uses: number[] = [];
  const bound: Array<[number, number]> = []; // where the bare name is a handed one
  const patterns: Array<[number, number]> = []; // where it is being bound

  for (const m of masked.matchAll(/\(|(?<![\w$.])fetch\s*=>/g)) {
    if (m[0] !== '(') {
      patterns.push([m.index, m.index + 5]);
      bound.push(arrowBody(masked, m.index + m[0].length));
      continue;
    }
    if (/(?<![\w$.])(?:if|for|while|switch|catch)\s*$/.test(masked.slice(Math.max(0, m.index - 12), m.index))) continue;
    const close = matchDelim(masked, m.index, '(', ')');
    if (close < 0 || !splitTop(masked.slice(m.index + 1, close), ',').some(bindsFetch)) continue;
    const body = bodyAfterParameters(masked, close);
    if (body) patterns.push([m.index, close]), bound.push(body);
  }

  for (const m of masked.matchAll(/(?<![\w$.])(?:const|let|var)\s+(?=\{|fetch(?![\w$]))/g)) {
    const from = m.index + m[0].length;
    const to = masked[from] === '{' ? matchDelim(masked, from, '{', '}') + 1 : from + 5;
    const init = masked.slice(to).match(/^\s*(?::[^=;]*)?=\s*/);
    if (to <= from || !init) continue;
    const pattern = masked.slice(from, to);
    if (GLOBAL_OBJECT.test(masked.slice(to + init[0].length)) && pattern.startsWith('{')) {
      if (/(?<![\w$])fetch(?![\w$])/.test(pattern)) uses.push(from);
    } else if (bindsFetch(pattern)) {
      patterns.push([from, to]);
      bound.push(enclosingBlock(masked, from));
    }
  }

  const signature = (open: number) => /^\s*:/.test(masked.slice(matchDelim(masked, open, '(', ')') + 1));
  const within = (ranges: Array<[number, number]>, at: number) => ranges.some(([from, to]) => from <= at && at < to);
  // A type's member follows a separator, or starts its line after a type (`string⏎fetch(url: string): …`);
  // a call in a ternary (`x ?⏎fetch(url) : y`) follows an operator.
  const startsMember = (before: string, at: number) =>
    /[{;,]$/.test(before) || (masked.slice(before.length, at).includes('\n') && /[\w$>\])}'"`]$/.test(before) && !/\bawait$/.test(before));
  // The kernel's `globalFetch` is the global one, bound to its receiver. `#fetch` is a class's own field:
  // what is assigned to it is judged where it is assigned.
  for (const m of masked.matchAll(/(?<![\w$#])(?:fetch|globalFetch)(?![\w$])/g)) {
    const before = masked.slice(0, m.index).trimEnd();
    const after = masked.slice(m.index + m[0].length);
    if (m[0] === 'globalFetch') {
      uses.push(m.index);
    } else if (/(?<![\w$.])typeof(?:\s+[\w$]+\s*\.)?$/.test(before)) {
      continue; // its type
    } else if (before.endsWith('.') && !before.endsWith('...')) {
      const receiver = before.match(/([\w$]+)\s*[?!]?\.$/)?.[1];
      if (!receiver || GLOBAL_OBJECT.test(receiver)) uses.push(m.index);
    } else if (/^\s*\??\s*:/.test(after) && !before.endsWith('?')) {
      continue; // a property's key, or a name with its type
    } else if (startsMember(before, m.index) && /^\s*\(/.test(after) && signature(masked.indexOf('(', m.index))) {
      continue; // `fetch(url: string): Promise<Response>;` in a type
    } else if (within(patterns, m.index) && !before.endsWith('=')) {
      continue;
    } else if (!within(bound, m.index)) {
      uses.push(m.index);
    }
  }
  return [...new Set(uses)].sort((a, b) => a - b);
}

/**
 * The app's connector file (`apps/docs/connectors/your-own.md`): the module its package.json names
 * in `substrat.connectors`, as `substrat push` reads it. Absolute; null when it names none. The
 * package is the one holding `dir`, which is its `src` or the package directory itself.
 */
function connectorFileOf(dir: string): string | null {
  const app = appOf(dir);
  const entry = app?.substrat.connectors;
  return app && typeof entry === 'string' && entry !== '' ? join(app.at, entry) : null;
}

interface AppDeclaration {
  connectors?: unknown;
  entry?: { routes?: unknown };
  runtimeNeeds?: { entry?: unknown };
}

/** The package holding `dir` and its `substrat` declaration, or null when its package.json is missing or unreadable. */
function appOf(dir: string): { at: string; substrat: AppDeclaration } | null {
  for (const at of [dir, dirname(dir)]) {
    const manifest = join(at, 'package.json');
    if (!existsSync(manifest)) continue;
    try {
      const substrat = (JSON.parse(readFileSync(manifest, 'utf8')) as { substrat?: AppDeclaration }).substrat;
      return { at, substrat: substrat && typeof substrat === 'object' ? substrat : {} };
    } catch {
      return null;
    }
  }
  return null;
}

/** The files a relative import may name: extensionless, with its written or emitted extension, or a directory. */
function relativeTargets(from: string, spec: string): string[] {
  const base = join(dirname(from), spec.replace(/\.(?:js|jsx|mjs|ts|tsx)$/, ''));
  return [`${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`, join(base, 'index.ts')].filter((file) => existsSync(file));
}

/** A file that builds or types a module's registration. */
const REGISTERS = /(?<![\w$])(?:ModuleRegistration|operationsFor|undeclaredOperations)(?![\w$])/;

/**
 * R3's routes file: the one a generated entry mounts, which package.json names in `substrat.entry.routes`. It answers
 * the app's requests outside any operation, so it is host code for the network rule, and for that rule alone.
 * Absolute; null when the app names none, and when module code reaches the file, which makes it module code too.
 *
 * Module code is taken widely: every walked file but the harness and the deployed entry, and a harness file that
 * names a registration. What those import is followed, harness files included. An import that is not relative
 * (an alias) is not resolved, so one that ends in the routes file's own name, or its folder's where it is an
 * `index`, counts as reaching it.
 */
function routesFileOf(pkg: PackageSpec, files: readonly string[]): string | null {
  const app = appOf(pkg.dir);
  const declared = app?.substrat.entry?.routes;
  if (!app || typeof declared !== 'string' || declared === '') return null;
  const routes = join(app.at, declared);
  if (!files.includes(routes)) return null;
  const sources = new Map<string, string>();
  const codeOf = (file: string) => sources.get(file) ?? sources.set(file, readFileSync(file, 'utf8')).get(file)!;
  const registers = (file: string) => REGISTERS.test(maskSource(codeOf(file)));
  if (registers(routes)) return null;
  const entry = join(app.at, deployedEntryOf(app.at, app.substrat));
  const own = basename(routes).replace(SOURCE_FILE, '');
  const named = own === 'index' ? [own, basename(dirname(routes))] : [own];
  const harness = new Set(pkg.harness);
  const queue = files.filter((file) => file !== routes && file !== entry
    && (!harness.has(relative(pkg.dir, file).split(sep).join('/')) || registers(file)));
  const seen = new Set(queue);
  while (queue.length > 0) {
    const file = queue.pop()!;
    for (const spec of importsHoweverWritten(codeOf(file))) {
      if (!spec.startsWith('.')) {
        if (named.includes(basename(spec).replace(SOURCE_FILE, '').replace(/^[#~]/, ''))) return null;
        continue;
      }
      for (const target of relativeTargets(file, spec)) {
        if (target === routes) return null;
        if (seen.has(target)) continue;
        seen.add(target);
        queue.push(target);
      }
    }
  }
  return routes;
}

/**
 * R2's test seams (#2155 review): the packages that hand a test what module code must never hold —
 * `@substrat-run/kernel/testing` mints a `BoundOperations` over any maps, and the two kits wrap it
 * and drive a host from outside. A subpath of one is refused as the package itself is.
 */
const TEST_SEAMS = new Set(['@substrat-run/kernel/testing', '@substrat-run/contract-tests', '@substrat-run/engine-test-kit']);

function checkModuleFile(
  file: string,
  rel: string,
  pkg: PackageSpec,
  tableOwners: Map<string, string>,
  connector: boolean,
  /** The app's routes file ({@link routesFileOf}): R3 does not judge it. */
  routes: boolean,
  out: Violation[],
): void {
  const source = readFileSync(file, 'utf8');

  checkForeignTables(rel, source, pkg.name, tableOwners, out);
  checkClock(rel, source, out);
  checkEngineCatch(rel, source, out);
  checkHandlerMapCast(rel, source, out);
  checkPlaceholderList(rel, source, out);
  checkHandBuiltCsv(rel, source, out);
  if (pkg.engine) checkSelectStar(rel, source, out);

  for (const spec of importsOf(source)) {
    if (pkg.engine && spec.startsWith('@substrat-run/engine-') && spec !== pkg.name) {
      out.push({ file: rel, rule: 'R1', message: `star topology — published module imports sibling module '${spec}'` });
    }
    const bare = spec.startsWith('node:') ? spec.slice(5) : spec;
    if ([...TEST_SEAMS].some((seam) => spec === seam || spec.startsWith(`${seam}/`))) {
      out.push({
        file: rel,
        rule: 'R2',
        message:
          `test seam — module code imports '${spec}', which exists to build what a module must not: ` +
          'operations no binder made, a host driven from outside. Keep it in test/',
      });
    } else if (spec === 'better-sqlite3' || spec.startsWith('@substrat-run/adapter-')) {
      out.push({ file: rel, rule: 'R2', message: `raw data access — module code imports '${spec}' (use ctx.sql)` });
    } else if (spec === 'cloudflare:workers') {
      out.push({
        file: rel,
        rule: 'R2',
        message:
          `ambient env — module code imports '${spec}', which exports the whole environment ` +
          `(every binding and secret, including the SCOPE DO namespace). Capabilities come from ` +
          `ctx; harness code (worker.ts, *-do.ts) is where DurableObject is imported`,
      });
    } else if (spec.startsWith('node:') || NODE_BUILTINS.has(bare)) {
      out.push({ file: rel, rule: 'R2', message: `platform escape — module code imports '${spec}'` });
    } else if (!routes && HTTP_CLIENTS.has(bare)) {
      out.push({ file: rel, rule: 'R3', message: `network — module code imports HTTP client '${spec}'` });
    }
  }

  if (connector) {
    for (const at of globalFetchUses(maskSource(source))) {
      out.push({
        file: rel,
        line: source.slice(0, at).split('\n').length,
        rule: 'R3',
        message: 'network — a connector uses the global fetch; call the one its context hands it (ctx.fetch)',
      });
    }
  } else if (!routes && /\bfetch\s*\(/.test(source)) {
    out.push({ file: rel, rule: 'R3', message: 'network — module code calls fetch()' });
  }

  const generatedMigration = rel.endsWith('/migrations.generated.ts') &&
    /^\/\*\*\r?\n \* GENERATED by /.test(source);
  for (const spineWrite of source.matchAll(/(insert\s+into|update|delete\s+from)\s+["'`]?_substrat_/gi)) {
    // The marker belongs to this SQL statement, not merely this file. It is only
    // meaningful in a generated migration, whose journal diff is a human checkpoint.
    const preceding = source.slice(0, spineWrite.index).trimEnd().split('\n').at(-1)?.trim();
    // Match the whole SET clause through WHERE. A prefix match would also admit
    // revoked_at = NULL (restoring access) or a second assignment to tuple columns.
    const tombstone = /^update\s+_substrat_tuples(?:\s+as\s+\w+)?\s+set\s+revoked_at\s*=\s*strftime\(\s*'%Y-%m-%dT%H:%M:%fZ'\s*,\s*'now'\s*\)\s+where\b[\s\S]*?;/i
      .test(source.slice(spineWrite.index));
    if (generatedMigration && tombstone && /^-- boundary-lint-allow R4 migration #\d+$/.test(preceding ?? '')) continue;
    out.push({
      file: rel,
      rule: 'R4',
      message: `spine write — module code mutates a _substrat_* table (${spineWrite[1]})`,
    });
  }
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

function packageNameOf(dir: string, fallback: string): string {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * Installed modules that own tables but are never linted here — they were
 * linted by their own CI before publish. Defaults to `@substrat-run/engine-*`;
 * third-party engines go in `config.externals`.
 *
 * Scans the package's shipped `dist`, where the migration SQL lives verbatim.
 */
function discoverExternals(root: string, configured?: string[]): PackageSpec[] {
  const specs: PackageSpec[] = [];

  if (configured) {
    for (const relDir of configured) {
      const dir = join(root, relDir);
      if (!existsSync(dir)) continue;
      specs.push({
        name: packageNameOf(dir, relDir),
        dir,
        lint: false,
        engine: false,
        harness: [],
        skip: ['node_modules'],
      });
    }
    return specs;
  }

  const scopeDir = join(root, 'node_modules', '@substrat-run');
  let entries: string[];
  try {
    entries = readdirSync(scopeDir);
  } catch {
    return specs;
  }
  for (const name of entries) {
    if (!name.startsWith('engine-')) continue;
    const dir = join(scopeDir, name);
    const dist = join(dir, 'dist');
    specs.push({
      // The OWNER is the package; the SCAN is its dist, where the migration SQL
      // lives verbatim. Narrowed to dist when there is one, because a directory
      // that is not shipped code can still contain the words `CREATE TABLE` —
      // an assertion message reading "no CREATE TABLE for <name>" in an engine's own
      // test suite registers a table called `for`, and every consumer that says
      // `for` in any SQL then "references a private table". A published install is
      // dist-only so this never fired there; a workspace-linked one (a monorepo
      // linting its own scaffold template) points at the full source tree.
      name: packageNameOf(dir, `@substrat-run/${name}`),
      dir: existsSync(dist) ? dist : dir,
      lint: false,
      engine: false,
      harness: [],
      skip: ['node_modules'],
    });
  }
  return specs;
}

/**
 * Monorepo shape: `engines/<e>/src` (all module code, R1 applies) and
 * `demos/<d>/src` (module code minus the harness files).
 */
function discoverMonorepo(root: string, harness: string[]): PackageSpec[] {
  const specs: PackageSpec[] = [];
  for (const group of ['engines', 'demos'] as const) {
    let pkgs: string[];
    try {
      pkgs = readdirSync(join(root, group));
    } catch {
      continue;
    }
    for (const pkg of pkgs) {
      const pkgDir = join(root, group, pkg);
      const srcDir = join(pkgDir, 'src');
      if (!existsSync(srcDir)) continue;
      let name: string;
      try {
        name = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).name;
      } catch {
        continue;
      }
      if (!name) continue;
      specs.push({
        name,
        dir: srcDir,
        lint: true,
        engine: group === 'engines',
        // An engine is module code all the way down — no harness exemptions.
        harness: group === 'engines' ? [] : harness,
      });
    }
  }
  // Platform verticals living in apps/ — e.g. apps/dashboard, the platform
  // vertical (a real vertical, not a demo). Only those with a `src/module.ts`
  // (the vertical marker); the other apps (console, control-plane, router, docs)
  // are not module code and are not scanned.
  try {
    for (const pkg of readdirSync(join(root, 'apps'))) {
      const srcDir = join(root, 'apps', pkg, 'src');
      if (!existsSync(join(srcDir, 'module.ts'))) continue;
      let name: string;
      try {
        name = JSON.parse(readFileSync(join(root, 'apps', pkg, 'package.json'), 'utf8')).name;
      } catch {
        continue;
      }
      if (name) specs.push({ name, dir: srcDir, lint: true, engine: false, harness });
    }
  } catch {
    /* no apps/ */
  }
  return specs;
}

/** Standalone vertical: one package, module code in `src`. */
function discoverStandalone(root: string, harness: string[]): PackageSpec[] {
  const srcDir = join(root, 'src');
  if (!existsSync(srcDir)) return [];
  return [
    {
      name: packageNameOf(root, 'the app'),
      dir: srcDir,
      lint: true,
      engine: false,
      harness,
    },
  ];
}

/**
 * Engine packages the project DECLARES a dependency on.
 *
 * This is what separates the two cases an empty ownership map can mean:
 *
 *   - "R5 has nothing to check because this vertical composes no engines" —
 *     legitimate. A vertical may own its whole domain (an e-commerce vertical
 *     reaching invoicing purely by event imports nothing). R5 is inert, and that
 *     is a fact about the project, not a failure of the linter.
 *   - "R5 checked nothing because the engines are declared but unresolvable" —
 *     a broken setup, and a silent pass. This is the case exit 2 exists for.
 *
 * Conflating them made zero-engine verticals unlintable, which contradicted the
 * documented (and supported) shape. The monorepo hid it: there, engines are
 * linted packages rather than externals, so the ownership map is never empty in
 * the way a standalone vertical's is.
 */
export function declaredEngines(root: string, config?: BoundaryLintConfig): string[] {
  // Explicit config is a declaration: the author said where engines live.
  if (config?.externals) return config.externals;
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const deps = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
      ...(pkg.peerDependencies ?? {}),
    };
    return Object.keys(deps).filter((n) => n.startsWith('@substrat-run/engine-'));
  } catch {
    return [];
  }
}

export function loadConfig(root: string): BoundaryLintConfig | undefined {
  for (const file of ['boundary-lint.config.json', '.boundary-lintrc.json']) {
    const p = join(root, file);
    if (existsSync(p)) return JSON.parse(readFileSync(p, 'utf8')) as BoundaryLintConfig;
  }
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    if (pkg?.substrat?.boundaryLint) return pkg.substrat.boundaryLint as BoundaryLintConfig;
  } catch {
    /* no package.json — fall through to auto-detection */
  }
  return undefined;
}

export function resolvePackages(root: string, config?: BoundaryLintConfig): PackageSpec[] {
  const harness = config?.harness ?? DEFAULT_HARNESS;

  const local: PackageSpec[] = config?.packages
    ? config.packages.map((p) => ({
        name: p.name ?? packageNameOf(join(root, p.src, '..'), p.src),
        dir: join(root, p.src),
        lint: true,
        engine: p.engine ?? false,
        // An engine is module code all the way down — no harness exemptions, the
        // same as `discoverMonorepo` gives `engines/*`. The default list exempts
        // `index.ts`, which in an engine is not a composition root but the whole
        // surface, so a config-declared engine was skipping the one file every
        // rule is about. An explicit `harness` still wins: saying so is a
        // declaration, and this only fills in the default.
        harness: p.harness ?? (p.engine ? [] : harness),
      }))
    : [...discoverMonorepo(root, harness), ...discoverStandalone(root, harness)].filter(
        // A monorepo root with its own src/ would double-count; monorepo wins.
        (p, _i, all) => !(all.length > 1 && p.name === 'the app'),
      );

  const externals = discoverExternals(root, config?.externals);
  const localNames = new Set(local.map((p) => p.name));

  // Dedupe: an engine present in the workspace AND in node_modules is one
  // owner. The workspace copy wins — it is the one being linted.
  return [...local, ...externals.filter((e) => !localNames.has(e.name))];
}

// ---------------------------------------------------------------------------
// R10 — the deployed worker mounts invocationLog first
// ---------------------------------------------------------------------------

/**
 * A top-level Hono app, however it is typed — `const`/`let`, an optional `export`, and an
 * optional type annotation before the `=`. Every deployed worker.ts and app.ts in this repo
 * constructs an unexported, untyped `const app = new Hono(...)`, but `src/app.ts` built and
 * exported for `worker.ts` to import is the ordinary shape of the split, and the identifier
 * itself stays fixed at `app` — REGISTRATION and MOUNT below assume it too, so a renamed
 * binding is a pre-existing, matching gap rather than a new one.
 */
const CONSTRUCTS_APP = /^(?:export\s+)?(?:const|let)\s+app(?:\s*:\s*[^=\n]+)?\s*=\s*new Hono\b/m;
/** Any registration on that app — `app.use(`, `app.get(`, `app.all(`, `app.on(`, … */
const REGISTRATION = /^app\.(\w+)\s*\(/gm;
/** The mount itself, as the first registration (`\s` spans the multi-line spelling). */
const MOUNT = /^app\.use\(\s*['"`]\*['"`]\s*,\s*invocationLog[<(]/;
/** …and the option it must carry to verify anything. */
const VERIFIES = /invocationLog\s*(?:<[^>]*>)?\s*\(\s*\{[\s\S]{0,600}?routerSecret\s*:/m;
/** The app as a value: not a property named `app` (`x.app`), though a spread (`...app`) is one. */
const APP_VALUE = /(?<![\w$])(?<!(?<!\.\.)\.\s*)app(?![\w$])/g;
/** A `(` after one of these opens a condition or a parameter list, never an argument list. */
const NOT_A_CALL = new Set(['if', 'while', 'for', 'switch', 'catch', 'function']);
/** …and after one of these it only groups, so the call (if any) is further out. */
const GROUPS = new Set(['return', 'await', 'typeof', 'void', 'delete', 'throw', 'case', 'in', 'of', 'instanceof', 'yield', 'else', 'do']);

/**
 * The `(` of the call that is handed the value at `at`, or -1 when it is no call's argument.
 * Walks outward through grouping parentheses and array and object literals, and stops at a
 * block, a condition, a parameter list or an arrow's body — a function that returns the value
 * is what its caller is handed.
 */
function callTaking(masked: string, at: number): number {
  let depth = 0;
  // A comma at this level: an arrow before it is a sibling argument's, not one around the value.
  let sibling = false;
  for (let i = at - 1; i >= 0; i--) {
    const c = masked[i]!;
    if (depth === 0 && c === ',') sibling = true;
    if (depth === 0 && !sibling && c === '>' && masked[i - 1] === '=') return -1;
    if (c === ')' || c === ']' || c === '}') depth++;
    if (c !== '(' && c !== '[' && c !== '{') continue;
    if (depth > 0) {
      depth--;
      continue;
    }
    sibling = false; // one level further out
    if (c === '[') continue;
    const before = masked.slice(0, i).trimEnd();
    if (c === '{') {
      if (/(?:[(,[:=?|&.]|\breturn)$/.test(before)) continue; // an object literal
      return -1;
    }
    const close = matchDelim(masked, i, '(', ')');
    if (close >= 0 && /^\s*(?:=>|\{)/.test(masked.slice(close + 1))) return -1;
    if (/\bfunction\b\s*\*?\s*[\w$]*\s*(?:<[^()]*>)?$/.test(before)) return -1;
    const word = /[\w$]+$/.exec(before)?.[0];
    if (word) {
      if (NOT_A_CALL.has(word)) return -1;
      if (GROUPS.has(word)) continue;
      return i;
    }
    // `f()(app)`, `fs[0](app)`, `mount<Env>(app)`, `mount?.(app)`, `mount!(app)`.
    if (/(?:[)\]]|(?<!=)>|\?\.|[\w$)\]]!)$/.test(before)) return i;
  }
  return -1;
}

/**
 * The offset of the first call after `from` that is handed the app, or -1. Such a call can
 * register routes on it (`door.mount(app)`, `mountOperations(app, …)`), and no text rule can
 * tell which ones do, so each counts. `app.fetch` and its like hand over a member rather than
 * the app; `app.basePath(…)` shares the app's router, so it does count.
 */
function firstCallTakingApp(masked: string, from: number): number {
  APP_VALUE.lastIndex = from;
  for (let m: RegExpExecArray | null; (m = APP_VALUE.exec(masked)); ) {
    const after = masked.slice(m.index + m[0].length);
    if (/^\s*!?\s*(?:\??\.(?!\s*basePath\b)|\[)/.test(after)) continue;
    // An object key or a typed parameter: `{ app: x }`, `(app: Hono)`.
    if (/^\s*\??\s*:/.test(after) && /[({,]$/.test(masked.slice(0, m.index).trimEnd())) continue;
    const call = callTaking(masked, m.index);
    if (call >= 0) return call;
  }
  return -1;
}

/**
 * R10's offence in one source file, or null when it is fine — also what this repo's own
 * `lint:invocation-log` runs, so the two can never disagree.
 *
 * Anchored on the FIRST registration rather than searching for the mount anywhere:
 * "present" is not the property that matters, "present before everything else" is, and a
 * check for mere presence would pass the exact arrangement that breaks. A registration is
 * an `app.<verb>(` or a call handed the app. Not seen: a helper that reaches `app` by
 * closure or under another name.
 */
export function invocationLogOffence(source: string): string | null {
  const constructed = CONSTRUCTS_APP.exec(source);
  if (!constructed) return null;
  const masked = maskSource(source);
  REGISTRATION.lastIndex = 0;
  const verb = REGISTRATION.exec(masked)?.index ?? -1;
  const call = firstCallTakingApp(masked, constructed.index + constructed[0].length);
  const handed = call >= 0 && (verb < 0 || call < verb);
  const first = handed ? call : verb;
  if (first < 0) return null;
  const lineStart = source.lastIndexOf('\n', first) + 1;
  const line = source.slice(lineStart).split('\n')[0]!.trim();
  const from = source.slice(first);
  const head = from.split('\n').slice(0, 14).join('\n');
  if (!MOUNT.test(from)) {
    const why = handed ? ' (a call handed `app` can register routes on it)' : '';
    return /invocationLog[<(]/.test(masked)
      ? `invocationLog() is mounted, but AFTER \`${line}\`${why} — Hono will not wrap the routes above it`
      : `no \`app.use('*', invocationLog({ routerSecret }))\` — the first registration is \`${line}\`${why}, so this app writes no tenant stamp and its dashboard logs stay empty`;
  }
  if (!VERIFIES.test(head)) {
    return 'invocationLog() is mounted first but passes no `routerSecret` — it can verify nothing, so it writes nothing';
  }
  return null;
}

/**
 * The app-constructing files reachable from a worker entry by relative import. Reachability
 * from the DEPLOYED entry is the point: a package's `server.ts` builds its own app for node,
 * with no router in front of it, and requiring the mount there would demand a no-op.
 */
function deployedAppFiles(entry: string): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    if (CONSTRUCTS_APP.test(source)) found.push(file);
    for (const m of source.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      // Only a file that exists is queued, into a worklist whose loop already dedupes.
      queue.push(...relativeTargets(file, m[1]!));
    }
  }
  return found;
}

/**
 * JSONC as wrangler reads it: `//` and `/* *\/` comments blanked where they sit outside a string,
 * and a comma before `}` or `]` dropped. String-aware, so a comment marker inside a value stays,
 * and a commented-out key is gone rather than read.
 */
function parseJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
      out += text.slice(start, i + 1);
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 1;
      out += ' ';
    } else {
      out += ch;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/**
 * The top-level `main` a vertical's authored `wrangler.jsonc` names, which is what `substrat push`
 * deploys when it declares no `runtimeNeeds` (#3524: meridian keeps its authored config and points
 * it at a generated entry). Parsed, not matched, so a `main` in a comment is never the one read.
 */
function wranglerMain(dir: string): unknown {
  let text: string;
  try {
    text = readFileSync(join(dir, 'wrangler.jsonc'), 'utf8');
  } catch {
    return undefined;
  }
  try {
    const cfg = parseJsonc(text);
    return cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? (cfg as { main?: unknown }).main : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The entry `substrat push` deploys for the vertical at `dir`, relative to it: the
 * `runtimeNeeds.entry` it declares (a generated `src/worker.generated.ts`, #3378), else its
 * authored `wrangler.jsonc`'s `main`, else `src/worker.ts`, normalized (`./src/x.ts` is `src/x.ts`).
 * A path that leaves the package is not one, and answers `src/worker.ts`. The gates that judge a deployed entry read it here
 * (R10, `lint:invocation-log`, `lint:schedule-sweeper`), so they judge the file that ships.
 */
export function deployedEntryOf(dir: string, substrat: { runtimeNeeds?: { entry?: unknown } }): string {
  const declared = substrat.runtimeNeeds ? substrat.runtimeNeeds.entry : wranglerMain(dir);
  if (typeof declared !== 'string' || declared.startsWith('/')) return 'src/worker.ts';
  // Canonical, so `./src/x.ts` and `src/x.ts` are one entry when a caller compares them.
  const rel = posix.normalize(declared.split('\\').join('/'));
  return rel === '..' || rel.startsWith('../') ? 'src/worker.ts' : rel;
}

/**
 * Every key `substrat.entry` reads, and the keys of the two that are objects. The one list the CLI
 * (`substrat entry`, `push`, `serve`) and this repository's `lint:entry` warn from, so they agree about
 * what is misspelt. The CLI's `EntryDeclaration` is held to it, so a key added there and not here does
 * not compile. `docs/architecture/generated-entry.md` says what each one does.
 */
export const ENTRY_KEYS = {
  entry: [
    'out', 'model', 'operations', 'ownerRole', 'join', 'world', 'document', 'attachments', 'routes', 'door', 'host',
    'mcpApps', 'connectors', 'services', 'people', 'refreshTokens', 'signUp', 'scopes', 'broker', 'routesFacet', 'platformHost',
  ],
  people: ['resolve', 'profile'],
  signUp: ['role', 'admits', 'record', 'setting', 'rateSetting'],
} as const;

/** How many single-character edits turn `a` into `b`. */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length]!;
}

/** The known key nearest to `key`, case aside. */
function nearestKey(key: string, known: readonly string[]): string {
  const far = (k: string) => editDistance(key.toLowerCase(), k.toLowerCase());
  return known.reduce((best, k) => (far(k) < far(best) ? k : best));
}

/** The first source file under `src/` that exports a `defineConnectors(...)` value, relative to `dir`, or null. */
function exportedConnectors(dir: string): string | null {
  const src = join(dir, 'src');
  if (!existsSync(src)) return null;
  for (const file of [...walk(src, new Set(['node_modules', 'dist', 'test', 'tests', '__tests__']))].sort()) {
    const text = readFileSync(file, 'utf8');
    if (!text.includes('defineConnectors')) continue;
    if (/\bexport\s+(?:default|const\s+\w+[^=;]*=)\s*defineConnectors\s*\(/.test(maskSource(text))) {
      return relative(dir, file).split(sep).join('/');
    }
  }
  return null;
}

/**
 * What `substrat.entry` says that nothing will act on, for the vertical at `dir`: one sentence each,
 * naming the remedy. Warnings and not refusals, because an app that carries such a key pushes today.
 *
 * - A key no emitter reads, under `substrat.entry` or its `people` and `signUp`: a misspelt one is
 *   otherwise ignored without a word. Each names the nearest key that is read.
 * - Connectors the app defines itself (`substrat.connectors`, or an exported `defineConnectors(...)`)
 *   that the generated entry does not mount, since `connectors` is left out unless asked for (#3525).
 */
export function entryWarnings(dir: string, substrat: { entry?: unknown; connectors?: unknown }): string[] {
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const entry = substrat.entry;
  if (!isObject(entry)) return [];
  const out: string[] = [];
  for (const [at, declared, known] of [
    ['substrat.entry', entry, ENTRY_KEYS.entry],
    ['substrat.entry.people', entry.people, ENTRY_KEYS.people],
    ['substrat.entry.signUp', entry.signUp, ENTRY_KEYS.signUp],
  ] as const) {
    if (!isObject(declared)) continue;
    for (const key of Object.keys(declared)) {
      if ((known as readonly string[]).includes(key)) continue;
      out.push(`${at}.${key} is not a key this version reads, so it does nothing. The nearest one it reads is \`${nearestKey(key, known)}\`.`);
    }
  }
  if (entry.connectors === undefined) {
    const named = typeof substrat.connectors === 'string' && substrat.connectors !== '' ? substrat.connectors : null;
    const file = named ?? exportedConnectors(dir);
    if (file !== null) {
      const says = named !== null
        ? `substrat.connectors names ${file}, and the generated entry does not mount its connectors`
        : `${file} exports connectors (defineConnectors), and package.json has no substrat.connectors, so no push declares them and the generated entry does not mount them`;
      const remedy = entry.routesFacet !== undefined
        ? 'An entry with substrat.entry.routesFacet can mount none.'
        : `Remedy: set ${named !== null ? '' : `substrat.connectors to "${file}" and `}substrat.entry.connectors to true, then emit the entry again.`;
      out.push(`${says}: the platform's calls into them are answered 501, unless a route of the app's own answers them. ${remedy}`);
    }
  }
  return out;
}

/** A package is a deployable vertical when the entry it deploys sits beside a `substrat.slug`. */
function deployableEntry(srcDir: string): string | null {
  let pkg: { substrat?: { slug?: unknown; runtimeNeeds?: { entry?: unknown } } };
  try {
    pkg = JSON.parse(readFileSync(join(srcDir, '..', 'package.json'), 'utf8'));
  } catch {
    return null;
  }
  if (typeof pkg.substrat?.slug !== 'string') return null;
  const entry = join(srcDir, '..', deployedEntryOf(join(srcDir, '..'), pkg.substrat));
  return existsSync(entry) ? entry : null;
}

function checkInvocationLog(root: string, pkg: PackageSpec, violations: Violation[]): void {
  const entry = deployableEntry(pkg.dir);
  if (!entry) return;
  for (const file of deployedAppFiles(entry)) {
    const why = invocationLogOffence(readFileSync(file, 'utf8'));
    if (why) violations.push({ file: relative(root, file).split(sep).join('/'), rule: 'R10', message: why });
  }
}

/** A hand-written call to the app's own API: `fetch`, a socket or an event stream given `/api…`. */
const OWN_API_CALL = /(?<![\w$.])(?:fetch|new\s+(?:WebSocket|EventSource))\s*\(\s*(['"`])\/api(?=[/?#'"`])/g;
/** Generated files and tests are not the app's pages. */
const NOT_A_PAGE = /\.generated\.|\.(?:test|spec)\.[cm]?[jt]sx?$/;

/**
 * The page source R14 reads for one vertical: where each declared client is written, up to and
 * including its `src` directory (`app/src/api.generated.ts` → `app/src`, `web/src/lib/x.ts` →
 * `web/src`), each refused; with no client declared, `app/src`, warned.
 */
export function clientCallDirs(pkgRoot: string): { dir: string; out: string | null }[] {
  let client: unknown;
  try {
    client = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')).substrat?.client;
  } catch {
    return [];
  }
  const outs = (client === undefined ? [] : [client].flat())
    .map((c) => (c && typeof c === 'object' ? (c as { out?: unknown }).out : undefined))
    .filter((o): o is string => typeof o === 'string');
  if (outs.length === 0) return existsSync(join(pkgRoot, 'app', 'src')) ? [{ dir: 'app/src', out: null }] : [];
  const dirs = new Map<string, string>();
  for (const out of outs) {
    const parts = posix.dirname(out).split('/');
    const src = parts.indexOf('src');
    const dir = src >= 0 ? parts.slice(0, src + 1).join('/') : parts.join('/');
    if (!dirs.has(dir)) dirs.set(dir, out);
  }
  return [...dirs].map(([dir, out]) => ({ dir, out }));
}

/** R14 over one file of an app's pages. `out` is the client it should call, null for a warning. */
export function checkClientCalls(rel: string, source: string, out: string | null, violations: Violation[]): void {
  if (!source.includes('/api')) return;
  const masked = maskSource(source, { literals: false });
  const lines = source.split('\n');
  const bare = masked.split('\n');
  const allowed = allowedLines(lines, bare, 'R14');
  // The allow line must say why: a block with no reason is the rule switched off unread.
  lines.forEach((line, i) => {
    const at = line.indexOf('boundary-lint-allow R14');
    if (at < 0 || !marks(line, bare[i] ?? '', 'boundary-lint-allow R14')) return;
    const reason = line.slice(at + 'boundary-lint-allow R14'.length).replace(/\*\/|-->|[:\-–—\s]/g, '');
    if (reason.length === 0) {
      violations.push({ file: rel, line: i + 1, rule: 'R14', message: '`boundary-lint-allow R14` says no reason: write why the generated client cannot make this call, on the same line' });
    }
  });
  for (const m of masked.matchAll(OWN_API_CALL)) {
    const line = lineAt(masked, m.index!);
    if (allowed.has(line)) continue;
    violations.push(
      out
        ? {
            file: rel,
            line,
            rule: 'R14',
            message:
              `a hand-written call to this app's own API (D-95): call it through the client generated in ${out}, ` +
              'or put it in a `boundary-lint-allow R14 <reason>` … `boundary-lint-end R14` block that says why the client cannot',
          }
        : {
            file: rel,
            line,
            rule: 'R14',
            warning: true,
            message:
              "a hand-written call to this app's own API (D-95): declare `substrat.client`, run `substrat client`, and call it " +
              'through the generated client. A warning while this app declares no client; refused once it does',
          },
    );
  }
}

function checkClientCallsOf(root: string, pkg: PackageSpec, violations: Violation[]): void {
  const pkgRoot = dirname(pkg.dir);
  for (const { dir, out } of clientCallDirs(pkgRoot)) {
    for (const file of walk(join(pkgRoot, dir), new Set(['node_modules', 'dist', 'test', 'tests', '__tests__']))) {
      if (NOT_A_PAGE.test(file)) continue;
      checkClientCalls(relative(root, file).split(sep).join('/'), readFileSync(file, 'utf8'), out, violations);
    }
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function lint(root: string, config?: BoundaryLintConfig): Violation[] {
  const packages = resolvePackages(root, config ?? loadConfig(root));
  const tableOwners = new Map<string, string>();
  const violations: Violation[] = [];

  // Pass 1: ownership. Harness files included — a table is owned wherever it
  // is created, and every package contributes, linted or not.
  for (const pkg of packages) {
    const skip = new Set(pkg.skip ?? ['node_modules', 'dist']);
    for (const file of walk(pkg.dir, skip)) collectTables(file, pkg.name, tableOwners);
  }

  // Pass 2: the rules, over local module code only.
  for (const pkg of packages) {
    if (!pkg.lint) continue;
    const skip = new Set(pkg.skip ?? ['node_modules', 'dist']);
    const harness = new Set(pkg.harness);
    const connectorFile = pkg.engine ? null : connectorFileOf(pkg.dir);
    const files = [...walk(pkg.dir, skip)];
    const routesFile = pkg.engine ? null : routesFileOf(pkg, files);
    for (const file of files) {
      const inPkg = relative(pkg.dir, file).split(sep).join('/');
      const fromRoot = relative(root, file).split(sep).join('/');
      checkLocalBroker(file, fromRoot, inPkg, violations);
      if (harness.has(inPkg)) continue;
      checkModuleFile(file, fromRoot, pkg, tableOwners, file === connectorFile, file === routesFile && file !== connectorFile, violations);
    }
    // R10 reads the deployed entry, which is harness — so it runs beside the walk, not in it.
    checkInvocationLog(root, pkg, violations);
    // R14 reads the app's pages, which are not module code: beside the walk too. Engines have none.
    if (!pkg.engine) checkClientCallsOf(root, pkg, violations);
  }

  return violations;
}

export function formatViolations(violations: Violation[]): string {
  return violations
    .map((v) => `  ${v.warning ? '!' : '✗'} ${v.file}${v.line ? `:${v.line}` : ''}: ${v.rule}${v.warning ? ' (warning)' : ''} ${v.message}`)
    .join('\n');
}
