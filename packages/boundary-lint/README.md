# @substrat-run/boundary-lint

The Substrat layer rules, enforced mechanically — in this monorepo or in a standalone vertical.

```sh
npx @substrat-run/boundary-lint
```

**Full documentation: https://substrat.net/reference/boundary-lint**

## Why this exists

Every other guardrail in Substrat fails **loud**. Branded IDs fail at compile time. Zod
fails at the boundary. `getScope` fails closed on a mismatched `(tenant, scope)` pair. A
work order cannot skip from `planned` to `closed`.

The layer rules are the ones that fail **silently**:

```ts
// The correct path — the engine's data through the engine's stable surface.
const lines = getReportedLines(ctx, orderId);

// The shortcut. Same rows. Test passes. Demo is green. Nothing fails.
const lines = ctx.sql.query('SELECT * FROM workorder_time_entries WHERE order_id = ?', [orderId]);
```

The second one works. That is the problem. It silently makes an engine's private column
layout part of your vertical's contract, so the engine can never ship a migration again
without breaking a vertical it has never heard of — which voids the promise the whole
model rests on: engines evolve additively, verticals extend by composition and never fork.

R5 has no runtime equivalent. At runtime the two lines are identical. Static analysis is
the only thing that can tell them apart, which is why this is a linter and not a check.

## The rules

| Rule | What it enforces |
|---|---|
| **R1** star topology | an engine never imports another `@substrat-run/engine-*` |
| **R2** no raw access | module code imports no `better-sqlite3`, no adapters, no `node:*` — data access is `ctx.sql` only |
| **R3** no network | module code never calls `fetch()` or imports an HTTP client. The app's connector file, the module `substrat.connectors` names, calls the `fetch` its context hands it, and never the global one. The routes file a generated entry mounts (`substrat.entry.routes`) may call `fetch`: that file alone, not what it imports, and not where module code reaches it |
| **R4** spine is sacred | module operations never *write* `_substrat_*` tables (reads are fine — timelines are projections); a generated migration may explicitly mark a permission-tuple revocation |
| **R5** tables private | module code never references another module's tables in SQL |
| **R6** no clock | module code never reads the wall clock (`new Date()`, `Date.now()`) — the operation's instant is `ctx.now()` |
| **R7** no bare catch | module code never catches an engine error outside `ctx.atomic` — a `catch` around a raw engine call commits its partial writes (under-fires; see below) |
| **R8** no `SELECT *` | an **engine** never reads with a star — a read names its columns, so the shape it publishes is its schema's rather than its table's |
| **R12** one list parameter | module code never writes `IN (${…})` with one `?` per value — a Durable Object refuses the 101st bound parameter, so a list goes in as ONE JSON array with `inList(values)` from `@substrat-run/contracts` |
| **R13** guarded CSV | module code never writes CSV by joining cells with `','` itself — a spreadsheet runs a cell starting with `=`, `+`, `-` or `@` as a formula, quoted or not, so a file goes through `csvTable(header, rows)` from `@substrat-run/contracts` |
| **R14** client calls | an app's pages call its own API through the client generated from its model: a `fetch`, `new WebSocket` or `new EventSource` to a literal `/api…` is refused in an app that declares `substrat.client`, and a warning in one that does not. A call the client cannot make opts out in a `boundary-lint-allow R14 <reason>` … `boundary-lint-end R14` block that says why |

**Module code** is everything reachable from a `ModuleRegistration` — operations and
consumers. Composition roots (`server.ts`, `seed.ts`, `worker.ts`, …) are harness, and are
exempt; they legitimately touch node, the adapter, and the network.

## Table ownership is derived, never declared

A table is owned by whichever module's `CREATE TABLE` created it. That fact ships inside
the published package — the migration SQL survives compilation into `dist/index.js`
verbatim — so ownership resolves identically from a workspace checkout or from
`node_modules`.

There is deliberately **no manifest field** declaring tables. It would be a second source
of truth, and second sources of truth drift: a manifest claiming `workorder_orders` while
the migration creates `workorder_orders_v2` would make the linter wave through a real
violation. The migration is the source of truth for what a table *is*, so it stays the
source of truth for who *owns* it.

Ownership keys on the **npm package name**, so a workspace link and an installed
dependency are the same owner.

## Configuration

Zero config in the two shapes that matter:

- **A standalone vertical** — module code in `src/`, engines in
  `node_modules/@substrat-run/engine-*`.
- **The Substrat monorepo** — `engines/<e>/src` and `demos/<d>/src`.

Otherwise, `boundary-lint.config.json` (or a `substrat.boundaryLint` key in
`package.json`):

```jsonc
{
  // Local module code: linted, and owns the tables its migrations create.
  "packages": [{ "name": "@acme/bike-shop", "src": "src", "harness": ["server.ts", "seed.ts"] }],
  // Ownership-only sources. Defaults to every installed @substrat-run/engine-*.
  // Add third-party engines here.
  "externals": ["node_modules/@acme/engine-thing"]
}
```

## Engine errors and `ctx.atomic` (R7)

An engine in-scope function is a plain call composed inside your operation's transaction, so
it has no boundary of its own. A bare `catch` around one leaves you holding its partial
writes — the rows its invariants were protecting — and commits them. `ctx.atomic` is the
boundary:

```ts
try {
  await ctx.atomic(() => completeWorkOrder(ctx, { orderId, billable }));
} catch {
  // the engine's rows, events, links, grants and platform intents are all gone;
  // your own writes survive, and it still commits once
}
```

`try`/`finally` with no `catch` is fine, and so is a catch that always rethrows
(`catch (e) { log(e); throw e }`): the operation still fails, so the whole transaction
rolls back either way.

### What R7 does not catch

A rule that misfires on ordinary code gets suppressed wholesale, which is worse than not
having it — so where R7 cannot be sure, it stays quiet. **A clean run is not a proof that no
engine error is swallowed.** Three shapes it does not flag:

```ts
// 1. The call moved into a local helper — R7 reads only the calls written in the `try`.
function finish(ctx, id) { return completeWorkOrder(ctx, { orderId: id }); }
try { await finish(ctx, id); } catch { /* not flagged */ }

// 2. The promise spelling — the rule is the `catch` CLAUSE.
await completeWorkOrder(ctx, { orderId }).catch(() => null);   // not flagged

// 3. An UNBRACED conditional rethrow as the catch's last statement.
try { await completeWorkOrder(ctx, { orderId }); }
catch (e) { if (rare) throw e; }        // not flagged — the throw is the last top-level statement

try { await completeWorkOrder(ctx, { orderId }); }
catch (e) { if (rare) { throw e } }     // flagged — braced, so the throw is not that statement
```

Widening any of these is a change to the linter with fixtures, not a change of character.

## Star reads in an engine (R8)

An engine publishes a shape. `SELECT *` publishes whatever columns the physical table
happens to have today, so the two drift apart silently: a vertical compiled against 0.3
and running against 0.4 reads a field that moved and puts **wrong data on a screen** — it
never throws, because at runtime both spellings return rows.

```ts
// The seam: the schema says which columns to ask for, and parses the row on the way out.
const rows = ctx.sql.query(`SELECT ${columnsOf(Order)} FROM workorder_orders`);
return rows.map((r) => returns(Order, 'listOrders', r));

// R8. Same rows today; a different shape after the next migration.
const rows = ctx.sql.query('SELECT * FROM workorder_orders');
```

R8 is scoped to **engine** packages (`engines/*` in the monorepo, `"engine": true` in the
config). A vertical starring its own table has no published seam to widen, and R5 already
stops it starring somebody else's. `SELECT COUNT(*)` is a number rather than a row shape
and is not flagged; `SELECT DISTINCT *` and the qualified `SELECT t.*` are.

The other half of the seam — proving every row-returning export goes through `returns()` —
is **not** linted. It needs the type checker this package deliberately does not carry, so
it stays a convention with an engine-side `test/seam.test.ts` behind it.

## A list is one parameter (R12)

A Durable Object's SQLite refuses a statement that binds more than 100 parameters. A list
written one `?` per value passes every test whose fixture has a handful of rows, and fails
the first hosted call whose list outgrew it:

```ts
// R12. Fine with five ids; refused in production with a hundred and one.
ctx.sql.exec(`UPDATE acme_items SET used = 1 WHERE id IN (${ids.map(() => '?').join(', ')})`, ids);

// One JSON array, read back with json_each — on both adapters, at any length.
import { inList } from '@substrat-run/contracts';
const list = inList(ids);
ctx.sql.exec(`UPDATE acme_items SET used = 1 WHERE id IN ${list.sql}`, list.params);
```

R12 fires where `IN (` (or `NOT IN (`) is followed by code: a template's `${…}` with only
placeholders before it (`IN (${…})`, `IN (?, ${…})`, `IN (?${',?'.repeat(n - 1)})`), or a string
ending in `IN (` continued with `+`. It fires when that code holds a placeholder literal (`'?'`,
`"?"`, `'?, '`, `',?'`, the numbered `` `?${i + 1}` ``), or uses a name — a `const` or a
`function` in the same file — that does, up to three names deep. A name resolves to the
nearest declaration before the use whose block holds it, unless a parameter list in between
shadows it; a statement ends at its `;` or at a line break that does not continue it; a
concatenated list ends at the literal that closes it (`')'`). It does not fire on
`VALUES (${…})`, whose width is the table's, on a subquery `IN (SELECT … ${…})`, on a ternary or
`?.`/`??`, nor on code with no placeholder literal in reach.

**What it cannot see**, so a clean run is not read as proof: a placeholder helper imported from
another file; a chain of names more than three deep; a list built by mutation (`sql += '?, '`
in a loop, `parts.push('?')`); and `IN (` joined to the code by anything but `${` or `+`
(`.concat`, an array `join` of SQL pieces). On the node adapter, `ctx.sql`'s run-time limit is
the check behind all of these.

Following a name is a heuristic read from the text, not a parse. Its remaining misreads — a `for`
loop variable, a parameter list holding parentheses (`(a = f(x)) =>`), destructuring
(`const { Q } =`, `const [Q] =`), `let Q;` with no initializer, a nested `function Q`, a return
type such as `Promise<{ … }>` whose `{` reads as a body, a `let` reassigned later — can make R12
fire only when a placeholder constant of the same name exists in an enclosing scope. The allow
block covers them.

A list whose length is fixed and short opts out in a `boundary-lint-allow R12` …
`boundary-lint-end R12` block.

## CSV is written by `csvTable` (R13)

Excel, LibreOffice and Google Sheets run a cell that starts with `=`, `+`, `-` or `@` as a
formula, so a contact named `=HYPERLINK("http://example.net","x")` reaches an exported file as a
working link. Quoting the cell per RFC 4180 does not stop it: a quoted `"=1+1"` is evaluated just
the same.

```ts
// R13. Quoted, and still a formula in the sheet.
return { csv: rows.map((r) => [r.name, r.email].map(quote).join(',')).join('\n') };

// Every cell guarded (a leading ') and then quoted.
import { csvTable } from '@substrat-run/contracts';
return { csv: csvTable(['name', 'email'], rows.map((r) => [r.name, r.email])) };
```

R13 fires on a comma join — `.join(',')`, `.join()`, a `','` either side of a `+`, a template's
`${a},${b}` — inside a function that says CSV: the word in code or a string (`csv:`, `toCsv`,
`CSV_HEADER`, `'text/csv'`, an operation key like `'crm/export-csv'` on the line its handler opens
on), never in a comment. The function is the outermost one holding the join, so a callback inside
a handler is judged by the handler. A file that uses `csvTable` or `csvCell` from
`@substrat-run/contracts` is not judged: a join there is one cell's own value (`tags.join(',')`), or
a row of cells `csvCell` already guarded. Neither is a join of a constant written in capitals
(`HEADER.join(',')`), which is the author's own text.

**What it cannot see**, so a clean run is not read as proof: a CSV the code never calls CSV (an
output named `text`, a helper named `rowsToText`); a delimiter other than a bare comma (`', '`,
`';'`, a tab); a delimiter held in a name (`.join(SEP)`); a row built by mutation (`line += cell +
sep`); a file that uses the helper for one export and joins another by hand; and anything outside
module code, such as a file a browser app assembles itself. It reaches too far in one shape: a
function that reads CSV without writing one (an import whose error message joins a value with
`','`). A join that is not a CSV row opts out in a `boundary-lint-allow R13` …
`boundary-lint-end R13` block.

## The escape hatch

A one-time extraction handoff (decision 27) opts out of R5 explicitly, in a block a
reviewer can see:

```ts
// boundary-lint-allow R5 — one-time extraction handoff, removed after the cutover
const legacy = ctx.sql.query('SELECT * FROM workorder_time_entries');
// boundary-lint-end R5
```

R6 has the same block for code that must read the real clock, R8 for a maintenance or
migration read whose row never leaves the engine, R12 for a placeholder list of fixed,
short length, and R13 for a comma join that is not a CSV row. R4 accepts only an update that sets
`_substrat_tuples.revoked_at` to the current non-null UTC timestamp, with no other
assignments and a statement-local SQL comment in a generated
`migrations.generated.ts` file. The comment names the issue whose migration diff a person
reviews before merge:

```sql
-- boundary-lint-allow R4 migration #1858
UPDATE _substrat_tuples
   SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE revoked_at IS NULL;
```

The next tombstone update needs its own marker; a marker in operation code has no effect.
Other spine writes stay forbidden. There is no escape hatch for R1–R3, and deliberately
none for R7 — there is no legitimate reason to swallow an engine error unprotected.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | the layer rules hold |
| `1` | violations found |
| `2` | **the linter could not do its job** |

Exit `2` matters more than it looks. R5 depends on knowing which module owns which table;
if no module code is found, or no engines resolve, every R5 check would trivially pass and
the linter would print a green light it had not earned. A pass that checked nothing is
worse than no linter at all, because an agent then trusts it. So it fails loudly instead.

## Flags

```
--root <dir>   project root (default: cwd)
--verbose      print what is being linted and where ownership came from
```

`--verbose` is the fastest way to confirm the ownership map is populated:

```
boundary-lint: linting
  · @acme/bike-shop  (/app/src)
boundary-lint: table ownership from
  · @substrat-run/engine-workorder  (/app/node_modules/@substrat-run/engine-workorder)
```

## Programmatic use

```ts
import { lint, formatViolations } from '@substrat-run/boundary-lint';

const violations = lint(process.cwd());
if (violations.length) console.error(formatViolations(violations));
```
