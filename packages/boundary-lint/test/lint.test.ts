import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { deployedEntryOf, entryWarnings, lint, maskSource, resolvePackages, declaredEngines, type Violation } from '../src/index.js';

// ---------------------------------------------------------------------------
// Fixtures: a standalone vertical with engines installed in node_modules, which
// is the shape the monorepo linter could never see. Engine ownership comes from
// the migration SQL in the package's shipped dist — exactly as npm delivers it.
// ---------------------------------------------------------------------------

const roots: string[] = [];

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'boundary-lint-'));
  roots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return root;
}

/** An installed engine: package.json + dist carrying its CREATE TABLEs. */
function engine(name: string, tables: string[]): Record<string, string> {
  const dir = `node_modules/@substrat-run/${name}`;
  return {
    [`${dir}/package.json`]: JSON.stringify({ name: `@substrat-run/${name}`, main: './dist/index.js' }),
    [`${dir}/dist/index.js`]: tables
      .map((t) => `export const m_${t} = { sql: \`CREATE TABLE ${t} (id TEXT PRIMARY KEY);\` };`)
      .join('\n'),
  };
}

const VERTICAL_PKG = JSON.stringify({ name: '@acme/bike-shop', type: 'module' });

function rules(vs: Violation[]): string[] {
  return vs.map((v) => v.rule);
}

afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------

describe('standalone vertical (engines in node_modules)', () => {
  it('R5 fires on an engine table and stays quiet on the vertical’s own', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-workorder', ['workorder_orders', 'workorder_time_entries']),
      'src/module.ts': `
        export const migrations = [{ version: '0001', sql: \`CREATE TABLE shop_customers (id TEXT);\` }];
        export function own(ctx) { return ctx.sql.query('SELECT * FROM shop_customers'); }
        export function foreign(ctx) { return ctx.sql.query('SELECT * FROM workorder_time_entries'); }
      `,
    });

    const violations = lint(root);

    expect(rules(violations)).toEqual(['R5']);
    expect(violations[0]!.message).toContain('workorder_time_entries');
    expect(violations[0]!.message).toContain('@substrat-run/engine-workorder');
    // The vertical's own table is never a violation.
    expect(violations[0]!.message).not.toContain('shop_customers');
  });

  it('resolves ownership from the published dist, so the map is not empty', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-invoicing', ['invoicing_lines']),
      'src/module.ts': 'export const x = 1;',
    });

    const owners = resolvePackages(root).filter((p) => !p.lint).map((p) => p.name);
    expect(owners).toContain('@substrat-run/engine-invoicing');
  });

  // A workspace-linked engine (a monorepo linting its own scaffold template, #878)
  // points at the whole source tree rather than the npm payload, so `dist` is not
  // the only thing under the package. Ownership must still come from the shipped
  // code: an engine's own test suite saying "no CREATE TABLE for <name>" otherwise
  // registers a table called `for`, and every consumer whose SQL contains the word
  // `for` is then told it references a private table. Six such violations is what
  // this repo's template lint reported before the scan was narrowed.
  it('ignores CREATE TABLE outside the shipped dist', () => {
    const dir = 'node_modules/@substrat-run/engine-invoicing';
    const root = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-invoicing', ['invoicing_lines']),
      // Not shipped, and not a table declaration — an assertion message.
      [`${dir}/test/entities.test.ts`]:
        "expect(actual, `no CREATE TABLE for '${entity.table}'`).toBeDefined();",
      // A `for` loop and an ordinary English `for` — R5 matches table names as whole
      // words anywhere on a line, so a phantom table called `for` flags both.
      'src/module.ts': `
        export const migrations = [{ version: '0001', sql: \`CREATE TABLE shop_jobs (id TEXT);\` }];
        /** Totals the jobs, one row for each. */
        export function ok(ctx) {
          let n = 0;
          for (const row of ctx.sql.query('SELECT * FROM shop_jobs')) n += 1;
          return n;
        }
      `,
    });

    expect(lint(root)).toEqual([]);
  });

  it('a clean vertical passes', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-workorder', ['workorder_orders']),
      'src/module.ts': `
        import { listOrders } from '@substrat-run/engine-workorder';
        export const migrations = [{ version: '0001', sql: \`CREATE TABLE shop_bikes (id TEXT);\` }];
        export function ok(ctx) { return { a: listOrders(ctx), b: ctx.sql.query('SELECT * FROM shop_bikes') }; }
      `,
    });

    expect(lint(root)).toEqual([]);
  });
});

describe('the spine (R4)', () => {
  it('reads of _substrat_* are legal — timelines are projections', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-workorder', ['workorder_orders']),
      'src/module.ts': `
        export function timeline(ctx) { return ctx.sql.query('SELECT type FROM _substrat_outbox'); }
      `,
    });

    expect(lint(root)).toEqual([]);
  });

  it('writes to _substrat_* are R4', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-workorder', ['workorder_orders']),
      'src/module.ts': `
        export function forge(ctx) { ctx.sql.exec("INSERT INTO _substrat_outbox (id) VALUES ('x')"); }
      `,
    });

    expect(rules(lint(root))).toEqual(['R4']);
  });

  it('allows only marked spine repair statements in a generated migration', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/migrations.generated.ts': `/**\n * GENERATED by a migration emitter\n */
        export const migrations = [{ sql: \`
          -- boundary-lint-allow R4 migration #1858
          UPDATE _substrat_tuples SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE revoked_at IS NULL;
          -- boundary-lint-allow R4 migration #1858
          DELETE FROM _substrat_tuples WHERE revoked_at IS NULL;
        \` }];`,
    });
    expect(rules(lint(root))).toEqual(['R4']); // the marker cannot authorize DELETE
  });

  it('accepts a marked statement in a generated migration', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/migrations.generated.ts': `/**\n * GENERATED by a migration emitter\n */
        export const migrations = [{ sql: \`
          -- boundary-lint-allow R4 migration #1858
          UPDATE _substrat_tuples SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE revoked_at IS NULL;
        \` }];`,
    });
    expect(lint(root)).toEqual([]);
  });

  it('accepts the same marked statement when the file has Windows line endings', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/migrations.generated.ts': `/**\r\n * GENERATED by a migration emitter\r\n */\r\nexport const migrations = [{ sql: \`\r\n-- boundary-lint-allow R4 migration #1858\r\nUPDATE _substrat_tuples SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE revoked_at IS NULL;\r\n\` }];`,
    });
    expect(lint(root)).toEqual([]);
  });

  it('rejects marked updates that restore grants or change other tuple columns', () => {
    const statements = [
      'UPDATE _substrat_tuples SET revoked_at = NULL WHERE relation = \'granted:conversation:read\';',
      "UPDATE _substrat_tuples SET revoked_at = 'now' WHERE revoked_at IS NULL;",
      "UPDATE _substrat_tuples SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), subject = 'principal:other' WHERE revoked_at IS NULL;",
      "UPDATE _substrat_tuples SET subject = 'principal:other', revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE revoked_at IS NULL;",
    ];
    for (const statement of statements) {
      const root = project({
        'package.json': VERTICAL_PKG,
        'src/migrations.generated.ts': `/**\n * GENERATED by a migration emitter\n */
          export const migrations = [{ sql: \`
            -- boundary-lint-allow R4 migration #1858
            ${statement}
          \` }];`,
      });
      expect(rules(lint(root)), statement).toEqual(['R4']);
    }
  });

  it('does not treat prose about a CREATE TABLE as an owned table', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-invoicing', ['orders']),
      'node_modules/@substrat-run/engine-invoicing/dist/note.js':
        "export const note = `no CREATE TABLE for 'orders'`;",
      'src/module.ts': 'export function run() { for (const row of []) return row; }\n',
    });
    expect(rules(lint(root))).not.toContain('R5');
  });

  it('does not accept an R4 migration marker in operation code', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/module.ts': `
        // -- boundary-lint-allow R4 migration #1858
        export function forge(ctx) { ctx.sql.exec('UPDATE _substrat_tuples SET revoked_at = 1'); }
      `,
    });
    expect(rules(lint(root))).toEqual(['R4']);
  });
});

describe('R2 / R3', () => {
  it('flags raw data access, platform escapes, and network', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-workorder', ['workorder_orders']),
      'src/module.ts': `
        import Database from 'better-sqlite3';
        import { readFileSync } from 'node:fs';
        import axios from 'axios';
        export function bad() { void fetch('https://example.com'); return [Database, readFileSync, axios]; }
      `,
    });

    expect(rules(lint(root)).sort()).toEqual(['R2', 'R2', 'R3', 'R3']);
  });

  it('flags the ambient env import, and only in module code', () => {
    // `import { env } from 'cloudflare:workers'` is one line, passes types, and
    // hands module code every binding the script declares — including its own
    // SCOPE namespace, which reaches ANOTHER scope's storage. `ctx.sql` cannot.
    const ambient = `
      import { env } from 'cloudflare:workers';
      export function reach(scopeId) { return env.SCOPE.get(env.SCOPE.idFromName(scopeId)); }
    `;
    const root = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-workorder', ['workorder_orders']),
      'src/module.ts': ambient,
    });

    expect(rules(lint(root))).toEqual(['R2']);

    // Harness code is where DurableObject legitimately comes from — same
    // exemption `node:*` already has, or every *-do.ts in the repo goes red.
    const root2 = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-workorder', ['workorder_orders']),
      'src/worker.ts': ambient,
      'src/module.ts': 'export const x = 1;',
    });

    expect(lint(root2)).toEqual([]);
  });

  it('flags a test seam imported by module code (#2155 review)', () => {
    // `@substrat-run/kernel/testing` mints operations over any maps, which is everything the
    // binder exists to stop; the kits wrap it. A test file is not walked, so it needs no exemption.
    const seams = (imports: string) =>
      rules(lint(project({ 'package.json': VERTICAL_PKG, ...engine('engine-workorder', ['workorder_orders']), 'src/module.ts': imports })));
    expect(seams(`import { forgeBoundOperationsForTest } from '@substrat-run/kernel/testing';`)).toEqual(['R2']);
    expect(seams(`import { testOperations } from '@substrat-run/contract-tests';`)).toEqual(['R2']);
    expect(seams(`import { createEngineTestKit } from '@substrat-run/engine-test-kit';`)).toEqual(['R2']);
    expect(seams(`export * from '@substrat-run/contract-tests/anything';`)).toEqual(['R2']);
    // Twins: the kernel itself, and a package that only shares the prefix.
    expect(seams(`import { operationsFor } from '@substrat-run/kernel';`)).toEqual([]);
    expect(seams(`import { x } from '@substrat-run/contract-tests-extra';`)).toEqual([]);
  });
});

describe("R3 in an app's connector file", () => {
  const withConnectors = (files: Record<string, string>, connectors = 'src/connectors.ts') =>
    lint(
      project({
        'package.json': JSON.stringify({ name: 'my-vertical', substrat: { connectors } }),
        'src/module.ts': 'export const x = 1;',
        ...files,
      }),
    );
  const connector = (source: string) => withConnectors({ 'src/connectors.ts': source });

  it('admits the fetch the context hands it, in every shape the guide shows', () => {
    const source = `
      import { defineConnectors } from '@substrat-run/vertical-host/connectors';
      import type { FetchLike } from '@substrat-run/kernel';
      // A connector never calls fetch() itself.
      async function signIn(fetch: FetchLike, secret: Record<string, string>): Promise<{ ok: boolean }> {
        const answer = await fetch('https://api.docbox.example/login', { method: 'POST', body: secret.user });
        return { ok: answer.ok };
      }
      const list = (fetch: typeof globalThis.fetch, since?: string) => fetch(\`https://api.docbox.example/docs?since=\${since}\`);
      const ping = (ctx: { fetch(url: string): Promise<Response> }) => ctx.fetch('https://api.docbox.example/ping');
      interface Ctx {
        secret: Record<string, string>
        fetch(url: string): Promise<Response>
      }
      class Held {
        #fetch: FetchLike;
        constructor(fetch: FetchLike) { this.#fetch = fetch; }
        me(ctx: Ctx) { return this.#fetch('https://api.docbox.example/me?of=' + ctx.secret.user); }
      }
      class Client {
        constructor(private readonly fetch: FetchLike) {}
        me() { return this.fetch('https://api.docbox.example/me'); }
      }
      export const connectors = defineConnectors({
        'acme.docbox': {
          async probeCandidate(secret, { fetch }) { return signIn(fetch, secret); },
          async probe(ctx) { return signIn(ctx.fetch, ctx.secret); },
          async sweep(ctx) {
            const { fetch, secret } = ctx;
            await ctx.fetch('https://api.docbox.example/docs');
            await fetch('https://api.docbox.example/more');
            return list(fetch, new Client(ctx.fetch).me.name);
          },
        },
      });
    `;
    expect(connector(source)).toEqual([]);
    // The same file, spelled as `package.json` may spell it.
    expect(withConnectors({ 'src/docbox.ts': source }, './src/docbox.ts')).toEqual([]);
  });

  it.each([
    ['called', `export const probe = async (ctx) => fetch('https://x.example');`],
    ['called off the global object', `export const probe = async (ctx) => globalThis.fetch('https://x.example');`],
    ['called through a cast', `export const probe = async (ctx) => (globalThis as any).fetch('https://x.example');`],
    ['handed to a helper', `export const probe = async (ctx) => signIn(fetch, ctx.secret);`],
    ['kept in a private field', `class C { #fetch = fetch; me() { return this.#fetch('x'); } }`],
    ['called on its own line of a ternary', `export const probe = async (ctx) => ctx.secret ?\n  fetch('x') : null;`],
    ['a default for a handed one', `export async function signIn(secret, f = fetch) { return f(secret); }`],
    ['destructured off the global object', `export const probe = async () => { const { fetch: f } = globalThis; return f('x'); };`],
    ['called where the parameter was renamed', `export const probe = async (s, { fetch: f }: { fetch: FetchLike }) => fetch('x');`],
    ['called beside a function that is handed one', `const a = (fetch) => fetch('x');\nexport const b = () => fetch('x');`],
    ['under the name the kernel gives it', `import { globalFetch as f } from '@substrat-run/kernel';\nexport const probe = () => f('x');`],
  ])('refuses the global fetch %s', (_how, source) => {
    expect(rules(connector(source))).toEqual(['R3']);
  });

  it('keeps every other rule, the HTTP client ban included', () => {
    expect(rules(connector(`import axios from 'axios';\nimport { readFileSync } from 'node:fs';`)).sort()).toEqual(['R2', 'R3']);
  });

  it('admits nothing in module code, ctx.fetch included', () => {
    const call = `export const op = async (ctx) => ctx.fetch('https://x.example');`;
    expect(withConnectors({ 'src/connectors.ts': call, 'src/module.ts': call }).map((v) => [v.rule, v.file])).toEqual([
      ['R3', 'src/module.ts'],
    ]);
    // No connector file declared: the filename alone buys nothing.
    expect(rules(lint(project({ 'package.json': VERTICAL_PKG, 'src/connectors.ts': call })))).toContain('R3');
  });
});

describe('R3 in the routes file a generated entry mounts', () => {
  const CALL = `export const mountRoutes = (app) => app.get('/api/x', async () => fetch('https://x.example'));`;
  const ENTRY = `import { mountRoutes } from './entry-routes.js';\nexport default mountRoutes;`;
  const withRoutes = (files: Record<string, string>, entry: object | null = { routes: 'src/entry-routes.ts' }) =>
    lint(
      project({
        'package.json': JSON.stringify({ name: 'my-vertical', substrat: { runtimeNeeds: { entry: 'src/worker.generated.ts' }, ...(entry ? { entry } : {}) } }),
        'src/worker.generated.ts': ENTRY,
        'src/entry-routes.ts': CALL,
        'src/module.ts': 'export const m: ModuleRegistration = {};',
        ...files,
      }),
    ).map((v) => `${v.rule} ${v.file}`);

  it('admits its fetch and its HTTP client, and holds every other rule there', () => {
    expect(withRoutes({})).toEqual([]);
    expect(withRoutes({}, { routes: './src/entry-routes.ts' })).toEqual([]);
    expect(withRoutes({ 'src/entry-routes.ts': `import ky from 'ky';\nimport { readFileSync } from 'node:fs';\n${CALL}` })).toEqual(['R2 src/entry-routes.ts']);
  });

  it.each<[string, Record<string, string>, string[]]>([
    ['the module next to it', { 'src/module.ts': CALL }, ['R3 src/module.ts']],
    ['a file it imports', { 'src/entry-routes.ts': `import './outside.js';\n${CALL}`, 'src/outside.ts': CALL }, ['R3 src/outside.ts']],
  ])('admits nothing in %s', (_where, files, found) => expect(withRoutes(files)).toEqual(found));

  it.each<[string, Record<string, string>]>([
    ['a module imports it', { 'src/module.ts': `import './entry-routes.js';` }],
    ['a module imports it through another file', { 'src/module.ts': `export * from './deep/index.js';`, 'src/deep/index.ts': `await import('../entry-routes');` }],
    ['a module imports it through a harness file', { 'src/module.ts': `import './routes.js';`, 'src/routes.ts': `export * from './entry-routes.js';` }],
    ['a module imports it by an alias', { 'src/module.ts': `import '#src/entry-routes.js';` }],
    ['a module imports it by an alias with no folder', { 'src/module.ts': `import '#entry-routes';` }],
    ['a harness file that registers a module imports it', { 'src/index.ts': `import './entry-routes.js';\nexport const m: ModuleRegistration = {};` }],
    ['it registers a module itself', { 'src/entry-routes.ts': `${CALL}\nexport const m = { operations: operationsFor(ops)({}) };` }],
  ])('is module code where %s', (_how, files) => expect(withRoutes(files)).toContain('R3 src/entry-routes.ts'));

  it.each([
    ['a list over lines', `import {\n  a,\n} from './entry-routes.js';`],
    ['a re-export over lines', `export {\n  a,\n} from './entry-routes.js';`],
    ['from on a line of its own', `import a\n  from\n  './entry-routes.js';`],
    ['after another statement', `const b = 1; import { a } from './entry-routes.js';`],
    ['a bare import after another statement', `const b = 1; import './entry-routes.js';`],
    ['no blanks at all', `import{a}from'./entry-routes.js';`],
    ['a comment in the list', `import {\n  a, // it's ours\n} from './entry-routes.js';`],
    ['import() of a template string', 'export const f = () => import(`./entry-routes.js`);'],
    ['import() with a comment and attributes', `export const f = () => import(/* why */ './entry-routes.js', {});`],
  ])('is module code however a module writes the import: %s', (_how, source) => expect(withRoutes({ 'src/module.ts': source })).toEqual(['R3 src/entry-routes.ts']));

  it('is host code still where a comment or a string alone names it', () => {
    expect(withRoutes({ 'src/module.ts': `export const s = "say; import './entry-routes.js'";\n/* so; import a from './entry-routes.js' */` })).toEqual([]);
  });

  it('is module code where a module names its folder by an alias', () => {
    const at = (module: string) => withRoutes({ 'src/routes/index.ts': CALL, 'src/entry-routes.ts': '', 'src/module.ts': module }, { routes: 'src/routes/index.ts' });
    expect(at('')).toEqual([]);
    expect(at(`import '@/routes';`)).toEqual(['R3 src/routes/index.ts']);
  });

  it('is not one where the app names none, and the name alone buys nothing', () => {
    expect(withRoutes({}, null)).toEqual(['R3 src/entry-routes.ts']);
    expect(withRoutes({ 'src/other.ts': CALL }, { routes: 'src/other.ts' })).toEqual(['R3 src/entry-routes.ts']);
    // `routes.ts` is harness by its place, named or not.
    expect(withRoutes({ 'src/routes.ts': CALL }, null)).toEqual(['R3 src/entry-routes.ts']);
  });
});

describe('harness exemption', () => {
  it('server.ts may touch node and the adapter; module code may not', () => {
    const harnessSrc = `
      import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
      import { readFileSync } from 'node:fs';
      export const host = new SqliteScopeHost({ dir: './data' });
      export const cfg = readFileSync('./cfg.json', 'utf8');
    `;
    const root = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-workorder', ['workorder_orders']),
      'src/server.ts': harnessSrc,
      'src/module.ts': 'export const x = 1;',
    });

    expect(lint(root)).toEqual([]);

    // The same code under a non-harness name is module code, and is not exempt.
    const root2 = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-workorder', ['workorder_orders']),
      'src/ops.ts': harnessSrc,
    });
    expect(rules(lint(root2)).sort()).toEqual(['R2', 'R2']);
  });

  it('config-do.ts may import the DurableObject base; module code may not', () => {
    // The per-instance CONFIG store `create-substrat` scaffolds. Its
    // `cloudflare:workers` import is the DO base class workerd requires, not a reach
    // for the ambient env — the same class as auth-do.ts. It was missing from the
    // list, so every scaffolded project failed its own R2 gate on minute one while
    // the violation message was busy advertising `*-do.ts` as harness.
    const configDo = `
      import { DurableObject } from 'cloudflare:workers';
      export class ConfigDO extends DurableObject {
        get(scope) { return this.ctx.storage.sql.exec('SELECT 1'); }
      }
    `;
    const root = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-workorder', ['workorder_orders']),
      'src/config-do.ts': configDo,
      'src/module.ts': 'export const x = 1;',
    });
    expect(lint(root)).toEqual([]);

    // The exemption is the NAME, not the import: the same file as module code is R2.
    const root2 = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-workorder', ['workorder_orders']),
      'src/config.ts': configDo,
    });
    expect(rules(lint(root2))).toEqual(['R2']);
  });
});

describe('R9 — the local peer broker (#1706)', () => {
  const brokerImport = `
    import { createLocalVerticalBroker } from '@substrat-run/adapter-sqlite/vertical-broker';
    export const broker = createLocalVerticalBroker({});
  `;

  it('server.ts and seed.ts may build a broker — the node harness is the trust domain', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/server.ts': brokerImport,
      'src/seed.ts': brokerImport,
      'src/module.ts': 'export const x = 1;',
    });
    expect(lint(root)).toEqual([]);
  });

  it('worker.ts may not — harness, but a deployed entry that would vouch for itself', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/worker.ts': brokerImport,
      'src/module.ts': 'export const x = 1;',
    });
    const violations = lint(root);
    expect(rules(violations)).toEqual(['R9']);
    expect(violations[0]!.file).toBe('src/worker.ts');
  });

  it('module code may not either — R9 beside the R2 its adapter import already earns', () => {
    const root = project({ 'package.json': VERTICAL_PKG, 'src/ops.ts': brokerImport });
    expect(rules(lint(root)).sort()).toEqual(['R2', 'R9']);
  });

  it('a dynamic import is the same reach — worker.ts is R9 either way', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/worker.ts': `
        export async function boot() {
          const { createLocalVerticalBroker } = await import('@substrat-run/adapter-sqlite/vertical-broker');
          return createLocalVerticalBroker({});
        }
      `,
      'src/module.ts': 'export const x = 1;',
    });
    expect(rules(lint(root))).toEqual(['R9']);
  });

  it('so is require() — the form a .mjs harness would reach for', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/worker.ts': `const broker = require('@substrat-run/adapter-sqlite/vertical-broker');\nexport default broker;`,
      'src/module.ts': 'export const x = 1;',
    });
    expect(rules(lint(root))).toEqual(['R9']);
  });

  it('twin: server.ts may reach it dynamically too — the exemption is the file, not the syntax', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/server.ts': `export const b = await import('@substrat-run/adapter-sqlite/vertical-broker');`,
      'src/module.ts': 'export const x = 1;',
    });
    expect(lint(root)).toEqual([]);
  });

  it('the exemption is the package-relative PATH: a nested server.ts is not a composition root', () => {
    const broker = `import { createLocalVerticalBroker } from '@substrat-run/adapter-sqlite/vertical-broker';\nexport const b = createLocalVerticalBroker({});`;
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/jobs/server.ts': broker,
    });
    // Module code, so the adapter import is R2 as well — but R9 is the one that would have
    // been missing while the exemption matched only the basename.
    expect(rules(lint(root)).sort()).toEqual(['R2', 'R9']);

    // …and the real composition root at the package's own root stays exempt.
    const root2 = project({ 'package.json': VERTICAL_PKG, 'src/server.ts': broker });
    expect(lint(root2)).toEqual([]);
  });

  it('the pure host itself is not the broker — importing the adapter root in server.ts stays clean', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/worker.ts': `import type { ScopeHost } from '@substrat-run/kernel';\nexport type H = ScopeHost;`,
      'src/server.ts': `import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';\nexport const H = SqliteScopeHost;`,
    });
    expect(lint(root)).toEqual([]);
  });
});

describe('a dynamic import is an import (#1706 review)', () => {
  // `importsOf` matched static syntax only, so every ban built on it — R1, R2, R3 and R9 —
  // was evaded by one rewrite. Each ban gets its dynamic form here, beside a clean twin.
  it('R2: module code cannot reach the adapter or node through import() or require()', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/ops.ts': `
        export async function read() {
          const db = await import('better-sqlite3');
          const fs = require('node:fs');
          return [db, fs];
        }
      `,
    });
    expect(rules(lint(root)).sort()).toEqual(['R2', 'R2']);
  });

  it('R3: module code cannot reach an HTTP client dynamically either', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/ops.ts': `export const send = async () => (await import('axios')).default;`,
    });
    expect(rules(lint(root))).toEqual(['R3']);
  });

  it('R1: an engine cannot dynamically import a sibling engine', () => {
    const root = project({
      'package.json': JSON.stringify({ name: '@substrat-run/engine-workorder', type: 'module' }),
      'boundary-lint.config.json': JSON.stringify({ packages: [{ src: 'src', engine: true }] }),
      'src/ops.ts': `export const x = async () => import('@substrat-run/engine-invoicing');`,
    });
    expect(rules(lint(root))).toEqual(['R1']);
  });

  it('twin: naming a permitted package dynamically is not a violation', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/ops.ts': `export const x = async () => import('@substrat-run/contracts');`,
    });
    expect(lint(root)).toEqual([]);
  });
});

describe('R5 escape hatch (decision 27)', () => {
  it('an explicit allow block suppresses R5, and only within the block', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-workorder', ['workorder_time_entries']),
      'src/module.ts': `
        export function extract(ctx) {
          // boundary-lint-allow R5 — one-time extraction handoff
          const old = ctx.sql.query('SELECT * FROM workorder_time_entries');
          // boundary-lint-end R5
          const sneaky = ctx.sql.query('SELECT * FROM workorder_time_entries');
          return [old, sneaky];
        }
      `,
    });

    const violations = lint(root);
    expect(rules(violations)).toEqual(['R5']);
    // Only the line outside the block is reported (line 1 is the template's
    // leading newline, so `sneaky` lands on 6).
    expect(violations[0]!.line).toBe(6);
  });
});

describe('zero-engine verticals (agent-loop-008)', () => {
  // A vertical may own its whole domain and compose nothing — reaching an engine
  // by event imports it not at all. R5 is then inert because there is nothing to
  // protect, which is a fact about the project, not a broken linter. The first
  // cut conflated "no engines declared" with "engines unresolvable" and made this
  // shape unlintable; the monorepo hid it, since there engines are linted
  // packages rather than externals.
  it('declares nothing → R5 is inert, and that is not an error', () => {
    const root = project({
      'package.json': JSON.stringify({ name: '@acme/shop', dependencies: { hono: '^4' } }),
      'src/module.ts': `
        export const migrations = [{ version: '0001', sql: \`CREATE TABLE shop_orders (id TEXT);\` }];
        export function list(ctx) { return ctx.sql.query('SELECT * FROM shop_orders'); }
      `,
    });

    expect(declaredEngines(root)).toEqual([]);
    expect(lint(root)).toEqual([]);
  });

  it('declares an engine → it is reported, so the CLI can refuse a green light it has not earned', () => {
    const root = project({
      'package.json': JSON.stringify({
        name: '@acme/shop',
        dependencies: { '@substrat-run/engine-workorder': '^0.3.0' },
      }),
      'src/module.ts': 'export const x = 1;',
      // …but node_modules is absent, so nothing resolves.
    });

    expect(declaredEngines(root)).toEqual(['@substrat-run/engine-workorder']);
    expect(resolvePackages(root).filter((p) => !p.lint)).toEqual([]);
  });

  it('finds engines in devDependencies too', () => {
    const root = project({
      'package.json': JSON.stringify({
        name: '@acme/shop',
        devDependencies: { '@substrat-run/engine-invoicing': '^0.2.0' },
      }),
      'src/module.ts': 'export const x = 1;',
    });

    expect(declaredEngines(root)).toEqual(['@substrat-run/engine-invoicing']);
  });
});

// ---------------------------------------------------------------------------
// R7 — catching an engine error outside ctx.atomic (#786)
//
// An engine in-scope function is composed inside the vertical's own transaction
// and has no boundary of its own, so a bare `catch` around it commits the rows
// the engine's invariants were protecting. `ctx.atomic` is the boundary; these
// fixtures pin exactly which shapes need it.
// ---------------------------------------------------------------------------

/** A vertical importing an engine, with `body` as its module code. */
function verticalWith(body: string): Record<string, string> {
  return {
    'package.json': VERTICAL_PKG,
    ...engine('engine-workorder', ['workorder_orders']),
    'src/module.ts': body,
  };
}

describe('R7 — engine errors and ctx.atomic', () => {
  it('a bare catch around an engine call is a violation, anchored at the call', () => {
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          try {
            await completeWorkOrder(ctx, { orderId: id, billable: true });
          } catch {
            return { ok: false };
          }
        }
      `),
    );

    const violations = lint(root);
    expect(rules(violations)).toEqual(['R7']);
    // The actionable place is the call, not the catch.
    expect(violations[0]!.line).toBe(5);
    expect(violations[0]!.message).toContain('completeWorkOrder');
    expect(violations[0]!.message).toContain('ctx.atomic');
  });

  it('the same call inside ctx.atomic passes', () => {
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          try {
            await ctx.atomic(() => completeWorkOrder(ctx, { orderId: id, billable: true }));
          } catch {
            return { ok: false };
          }
        }
      `),
    );

    expect(lint(root)).toEqual([]);
  });

  it('atomic reached through a destructured alias still counts', () => {
    // `const { atomic } = ctx` is the same boundary; the rule matches the call,
    // not the receiver.
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          const { atomic } = ctx;
          try {
            await atomic(async () => {
              await completeWorkOrder(ctx, { orderId: id });
            });
          } catch {
            return { ok: false };
          }
        }
      `),
    );

    expect(lint(root)).toEqual([]);
  });

  it('a re-throwing catch passes — the transaction still rolls back (question 3)', () => {
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          try {
            await completeWorkOrder(ctx, { orderId: id });
          } catch (e) {
            ctx.sql.exec('INSERT INTO shop_audit (note) VALUES (?)', ['failed']);
            throw e;
          }
        }
      `),
    );

    expect(lint(root)).toEqual([]);
  });

  it('rethrowing a WRAPPED error passes too — the operation still fails', () => {
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          try {
            await completeWorkOrder(ctx, { orderId: id });
          } catch (e) {
            throw new Error(\`could not complete \${id}: \${(e).message}\`);
          }
        }
      `),
    );

    expect(lint(root)).toEqual([]);
  });

  it('a destructured catch binding is not mistaken for the catch block', () => {
    // `catch ({ message })` is legal, and its brace is not the block's. Reading
    // the binding as the body makes a rethrowing catch look like a swallow.
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          try {
            await completeWorkOrder(ctx, { orderId: id });
          } catch ({ message }) {
            throw new Error(message);
          }
        }
      `),
    );

    expect(lint(root)).toEqual([]);
  });

  it('a catch that only SOMETIMES throws is still a violation', () => {
    // The throw is nested in an `if` block, so there is a path that swallows —
    // and that path is the #770 bug.
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          try {
            await completeWorkOrder(ctx, { orderId: id });
          } catch (e) {
            if (fatal(e)) {
              throw e;
            }
            return { ok: false };
          }
        }
      `),
    );

    expect(rules(lint(root))).toEqual(['R7']);
  });

  it('the UNBRACED conditional rethrow is a known under-fire, pinned here', () => {
    // `if (rare) throw e;` puts the throw at the catch's top level, so the
    // "last top-level statement is a throw" test reads it as an always-rethrow
    // and R7 stays quiet — while the braced spelling above IS flagged. That is
    // the documented limit (header, README, reference, RFC); a fixture is what
    // keeps it a decision rather than something that drifts unnoticed.
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          try {
            await completeWorkOrder(ctx, { orderId: id });
          } catch (e) {
            if (fatal(e)) throw e;
          }
        }
      `),
    );

    expect(lint(root)).toEqual([]);
  });

  it('try/finally with no catch passes — it swallows nothing (question 2)', () => {
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        export async function complete(ctx, id, done) {
          try {
            await completeWorkOrder(ctx, { orderId: id });
          } finally {
            done();
          }
        }
      `),
    );

    expect(lint(root)).toEqual([]);
  });

  it('resolves an aliased import to the local name', () => {
    const root = project(
      verticalWith(`
        import { completeWorkOrder as finish } from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          try {
            await finish(ctx, { orderId: id });
          } catch {
            return { ok: false };
          }
        }
      `),
    );

    const violations = lint(root);
    expect(rules(violations)).toEqual(['R7']);
    expect(violations[0]!.message).toContain('finish');
  });

  it('resolves a namespace import, and names the MEMBER it saw', () => {
    // The message quotes the call and suggests wrapping it, so reporting the
    // binding alone would name something un-callable and hand the developer
    // `ctx.atomic(() => wo(…))` — code that does not compile and does not
    // locate the call either.
    const root = project(
      verticalWith(`
        import * as wo from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          try {
            await wo.completeWorkOrder(ctx, { orderId: id });
          } catch {
            return { ok: false };
          }
        }
      `),
    );

    const violations = lint(root);
    expect(rules(violations)).toEqual(['R7']);
    expect(violations[0]!.message).toContain("'wo.completeWorkOrder'");
    expect(violations[0]!.message).toContain('ctx.atomic(() => wo.completeWorkOrder(…))');
  });

  it('an optional call is the same call — `finish?.(…)`', () => {
    // `?.()` writes the same rows and throws the same error; only the spelling
    // differs, so it must not be a way past the rule.
    const root = project(
      verticalWith(`
        import { completeWorkOrder as finish } from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          try {
            await finish?.(ctx, { orderId: id });
          } catch {
            return { ok: false };
          }
        }
      `),
    );

    expect(rules(lint(root))).toEqual(['R7']);
  });

  it('an optional call through a namespace, in both places `?.` can sit', () => {
    const root = project(
      verticalWith(`
        import * as wo from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          try {
            await wo.completeWorkOrder?.(ctx, { orderId: id });
          } catch {
            return { ok: false };
          }
        }
        export async function start(ctx, id) {
          try {
            await wo?.createWorkOrder(ctx, { orderId: id });
          } catch {
            return { ok: false };
          }
        }
      `),
    );

    const violations = lint(root);
    expect(rules(violations)).toEqual(['R7', 'R7']);
    expect(violations[0]!.message).toContain("'wo.completeWorkOrder'");
    expect(violations[1]!.message).toContain("'wo.createWorkOrder'");
  });

  it('a type-only import binds no callable — nothing to catch', () => {
    const root = project(
      verticalWith(`
        import type { WorkOrder } from '@substrat-run/engine-workorder';
        export function summarize(ctx, order) {
          try {
            return JSON.parse(order.payload);
          } catch {
            return undefined;
          }
        }
      `),
    );

    expect(lint(root)).toEqual([]);
  });

  it('an inline `type` specifier is not a callable either', () => {
    const root = project(
      verticalWith(`
        import { type WorkOrder, PERM } from '@substrat-run/engine-workorder';
        export function summarize(ctx, order) {
          try {
            return JSON.parse(order.payload);
          } catch {
            return { perm: PERM };
          }
        }
      `),
    );

    expect(lint(root)).toEqual([]);
  });

  it('catching the vertical’s OWN error is not R7 — only engine calls are', () => {
    // The vertical's own writes are already inside the operation's transaction;
    // if it throws, everything rolls back. R7 is about the engine seam only.
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        function resolveDiscount(ctx, code) { throw new Error(code); }
        export function quote(ctx, code) {
          try {
            return resolveDiscount(ctx, code);
          } catch {
            return null;
          }
        }
      `),
    );

    expect(lint(root)).toEqual([]);
  });

  it('constructing an engine error class is not calling into the engine', () => {
    const root = project(
      verticalWith(`
        import { SlotUnavailable } from '@substrat-run/engine-workorder';
        export function book(ctx, slot) {
          try {
            if (!slot) throw new SlotUnavailable('gone');
            return slot;
          } catch (e) {
            return e instanceof SlotUnavailable ? null : undefined;
          }
        }
      `),
    );

    expect(lint(root)).toEqual([]);
  });

  it('one guarded call does not excuse an unguarded sibling in the same try', () => {
    const root = project(
      verticalWith(`
        import { completeWorkOrder, cancelWorkOrder } from '@substrat-run/engine-workorder';
        export async function finish(ctx, id) {
          try {
            await ctx.atomic(() => completeWorkOrder(ctx, { orderId: id }));
            await cancelWorkOrder(ctx, { orderId: id });
          } catch {
            return { ok: false };
          }
        }
      `),
    );

    const violations = lint(root);
    expect(rules(violations)).toEqual(['R7']);
    expect(violations[0]!.message).toContain('cancelWorkOrder');
    expect(violations[0]!.line).toBe(6);
  });

  it('fires on each offending try separately', () => {
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        export async function a(ctx, id) {
          try { await completeWorkOrder(ctx, { orderId: id }); } catch { return 1; }
        }
        export async function b(ctx, id) {
          try { await completeWorkOrder(ctx, { orderId: id }); } catch { return 2; }
        }
      `),
    );

    expect(rules(lint(root))).toEqual(['R7', 'R7']);
  });

  it('an outer catch is a violation even when an inner one rethrows', () => {
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          try {
            try {
              await completeWorkOrder(ctx, { orderId: id });
            } catch (e) {
              throw e;
            }
          } catch {
            return { ok: false };
          }
        }
      `),
    );

    // The inner catch is clean; the outer one still swallows the engine error.
    expect(rules(lint(root))).toEqual(['R7']);
  });

  it('harness code is exempt, as it is for every other rule', () => {
    const swallow = `
      import { completeWorkOrder } from '@substrat-run/engine-workorder';
      export async function complete(ctx, id) {
        try {
          await completeWorkOrder(ctx, { orderId: id });
        } catch {
          return { ok: false };
        }
      }
    `;
    const root = project({
      'package.json': VERTICAL_PKG,
      ...engine('engine-workorder', ['workorder_orders']),
      'src/seed.ts': swallow,
      'src/module.ts': 'export const x = 1;',
    });

    expect(lint(root)).toEqual([]);
  });

  it('there is no escape hatch — an allow block does not silence it', () => {
    // Deliberate (#786 question 4): unlike R5's one-time data handoff, there is
    // no legitimate reason to swallow an engine error unprotected.
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        export async function complete(ctx, id) {
          // boundary-lint-allow R7 — wishful thinking
          try {
            await completeWorkOrder(ctx, { orderId: id });
          } catch {
            return { ok: false };
          }
          // boundary-lint-end R7
        }
      `),
    );

    expect(rules(lint(root))).toEqual(['R7']);
  });
});

describe('R7 — the masking pass', () => {
  it('a comment or a string mentioning the call is not the call', () => {
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        export function describeIt(ctx) {
          /* Do not write: try { completeWorkOrder(ctx, x) } catch { swallow } */
          try {
            return ctx.sql.query('SELECT * FROM shop_notes WHERE body = ?', ['completeWorkOrder(x)']);
          } catch {
            return [];
          }
        }
      `),
    );

    expect(lint(root)).toEqual([]);
  });

  it('braces inside a regex or a template literal do not break brace matching', () => {
    // If the mask mis-reads either, the try block's extent is wrong and the rule
    // silently stops finding anything — the failure mode worth a fixture.
    const root = project(
      verticalWith(`
        import { completeWorkOrder } from '@substrat-run/engine-workorder';
        const DATE = /^\\d{4}-\\d{2}-\\d{2}$/;
        export async function complete(ctx, id, when) {
          const label = \`order {\${id}} on \${when}\`;
          if (!DATE.test(when)) return label;
          try {
            await completeWorkOrder(ctx, { orderId: id });
          } catch {
            return label;
          }
        }
      `),
    );

    const violations = lint(root);
    expect(rules(violations)).toEqual(['R7']);
    expect(violations[0]!.line).toBe(8);
  });

  it('an engine call inside a template expression still counts', () => {
    const root = project(
      verticalWith(`
        import { getReportedLines } from '@substrat-run/engine-workorder';
        export function summary(ctx, id) {
          try {
            return \`lines: \${getReportedLines(ctx, id).length}\`;
          } catch {
            return 'lines: ?';
          }
        }
      `),
    );

    expect(rules(lint(root))).toEqual(['R7']);
  });
});

// ---------------------------------------------------------------------------
// R8 — `SELECT *` in an engine (#970)
//
// The mechanical half of #771's seam: `returns()` parses on the way out and
// `columnsOf()` says which columns to ask for, but nothing stopped the next
// engine from starring again. These fixtures use the MONOREPO shape, because
// `engine: true` is what scopes the rule and that is where it comes from.
// ---------------------------------------------------------------------------

/** A monorepo engine at `engines/<name>/src/index.ts`. */
function monorepoEngine(name: string, body: string): Record<string, string> {
  return {
    'package.json': JSON.stringify({ name: '@substrat-run/substrat', type: 'module' }),
    [`engines/${name}/package.json`]: JSON.stringify({ name: `@substrat-run/engine-${name}` }),
    [`engines/${name}/src/index.ts`]: body,
  };
}

describe('R8 — star reads in an engine', () => {
  it('fires on a star read, anchored at the SELECT', () => {
    const root = project(
      monorepoEngine(
        'workorder',
        `
        export const migrations = [{ version: '0001', sql: \`CREATE TABLE workorder_orders (id TEXT);\` }];
        export function listOrders(ctx) {
          return ctx.sql.query('SELECT * FROM workorder_orders');
        }
      `,
      ),
    );

    const violations = lint(root);
    expect(rules(violations)).toEqual(['R8']);
    expect(violations[0]!.line).toBe(4);
    expect(violations[0]!.file).toBe('engines/workorder/src/index.ts');
  });

  it('a named-column read passes', () => {
    const root = project(
      monorepoEngine(
        'workorder',
        `
        export const migrations = [{ version: '0001', sql: \`CREATE TABLE workorder_orders (id TEXT, state TEXT);\` }];
        export function listOrders(ctx) {
          return ctx.sql.query('SELECT id, state FROM workorder_orders');
        }
      `,
      ),
    );

    expect(lint(root)).toEqual([]);
  });

  it('the prose warning against the star is not the star — comments are stripped', () => {
    // Every engine in this repo carries this docblock directly above the read it
    // is describing. A rule that fires on its own description gets deleted.
    const root = project(
      monorepoEngine(
        'workorder',
        `
        /**
         * Never \`SELECT *\`: that pins the shape a read returns to whatever the
         * physical table holds. // SELECT * FROM anything
         */
        export function listOrders(ctx) {
          return ctx.sql.query('SELECT id FROM workorder_orders');
        }
      `,
      ),
    );

    expect(lint(root)).toEqual([]);
  });

  it('catches the multi-line and DISTINCT and qualified spellings', () => {
    const root = project(
      monorepoEngine(
        'booking',
        `
        export function a(ctx) {
          return ctx.sql.query(\`
            SELECT
              *
            FROM booking_slots
          \`);
        }
        export function b(ctx) { return ctx.sql.query('SELECT DISTINCT * FROM booking_slots'); }
        export function c(ctx) { return ctx.sql.query('SELECT s.* FROM booking_slots s'); }
      `,
      ),
    );

    const violations = lint(root);
    expect(rules(violations)).toEqual(['R8', 'R8', 'R8']);
    expect(violations.map((v) => v.line)).toEqual([4, 9, 10]);
  });

  it('COUNT(*) is a number, not a row shape', () => {
    const root = project(
      monorepoEngine(
        'metering',
        `
        export function total(ctx) {
          return ctx.sql.query('SELECT COUNT(*) AS n FROM metering_events');
        }
      `,
      ),
    );

    expect(lint(root)).toEqual([]);
  });

  it('the allow block suppresses it, and only within the block', () => {
    const root = project(
      monorepoEngine(
        'absence',
        `
        export function backfill(ctx) {
          // boundary-lint-allow R8 — maintenance read, the row never leaves the engine
          const rows = ctx.sql.query('SELECT * FROM absence_requests');
          // boundary-lint-end R8
          const leaked = ctx.sql.query('SELECT * FROM absence_requests');
          return [rows, leaked];
        }
      `,
      ),
    );

    const violations = lint(root);
    expect(rules(violations)).toEqual(['R8']);
    expect(violations[0]!.line).toBe(6);
  });

  it('the marker only opens the hatch from a COMMENT, never from a string', () => {
    // An opt-out is a statement to the next reviewer. A string that happens to
    // quote the directive — a help message, a test fixture, a docs example —
    // must not silence the rule for everything after it.
    const root = project(
      monorepoEngine(
        'absence',
        `
        export const HELP = 'write boundary-lint-allow R8 above the read';
        export function all(ctx) { return ctx.sql.query('SELECT * FROM absence_requests'); }
      `,
      ),
    );

    const violations = lint(root);
    expect(rules(violations)).toEqual(['R8']);
    expect(violations[0]!.line).toBe(3);
  });

  it('is scoped to engines — a vertical starring its OWN table is not R8', () => {
    // A vertical has no published seam for a star to widen, and R5 already stops
    // it starring somebody else's table.
    const root = project({
      'package.json': VERTICAL_PKG,
      'src/module.ts': `
        export const migrations = [{ version: '0001', sql: \`CREATE TABLE shop_customers (id TEXT);\` }];
        export function all(ctx) { return ctx.sql.query('SELECT * FROM shop_customers'); }
      `,
    });

    expect(lint(root)).toEqual([]);
  });

  it('an engine declared through config is an engine too', () => {
    const root = project({
      'package.json': JSON.stringify({ name: '@acme/engine-thing', type: 'module' }),
      'boundary-lint.config.json': JSON.stringify({
        packages: [{ name: '@acme/engine-thing', src: 'src', engine: true }],
      }),
      'src/index.ts': `export function all(ctx) { return ctx.sql.query('SELECT * FROM thing_rows'); }`,
    });

    expect(rules(lint(root))).toEqual(['R8']);
  });
});

// ---------------------------------------------------------------------------
// R11 — a registration's handler map is never cast (#1835)
//
// The binder refuses a cast ENTRY by type; a cast of the WHOLE map is the one spelling no type
// can see, because `never` and `any` are assignable to anything.
// ---------------------------------------------------------------------------

/**
 * A vertical whose `src/module.ts` registers with `registration` as the object's body, after
 * `top` — module-level code the registration may name.
 */
function registers(registration: string, top = ''): string {
  return project({
    'package.json': VERTICAL_PKG,
    'src/module.ts': `
      import { operationsFor, undeclaredOperations } from '@substrat-run/kernel';
      import { shopOperations } from './operations.js';
      const addOp = async () => ({});
      export const shopModule = {
        manifest,
        ${registration}
      };
      ${top}
    `,
  });
}

describe('R11 — a cast handler map (#1835)', () => {
  it('passes a map handed over as the binder made it', () => {
    expect(lint(registers(`...operationsFor(shopOperations)({ 'shop/add': addOp }),`))).toEqual([]);
    expect(lint(registers(`...operationsFor(shopOperations)(OPERATIONS),`))).toEqual([]);
    expect(lint(registers(`...undeclaredOperations('no surface', { 'shop/add': addOp }),`))).toEqual([]);
  });

  it('fires on a cast on one ENTRY of a binder\'s handlers — `as` or angle-bracket (#2155 review)', () => {
    // The type sees an entry only when the cast erases it to `any`; `as OperationHandler<…>` or a
    // cast to a narrower function type passes it, which is why the deleted text rule refused all of them.
    const entry = (handlers: string, top = '') => rules(lint(registers(`...operationsFor(shopOperations)(${handlers}),`, top)));
    expect(entry(`{ 'shop/add': addOp as never }`)).toEqual(['R11']);
    expect(entry(`{ 'shop/add': (addOp as (...a: any[]) => any) }`)).toEqual(['R11']);
    expect(entry(`{ 'shop/add': <OperationHandler<never, unknown>>addOp }`)).toEqual(['R11']);
    expect(entry(`{ ...(SHARED as never) }`)).toEqual(['R11']);
    expect(entry(`OPERATIONS`, `const OPERATIONS = { 'shop/add': addOp as never };`)).toEqual(['R11']);
    expect(rules(lint(registers(`...undeclaredOperations('why', { 'shop/add': addOp as never }),`)))).toEqual(['R11']);
    // Twins: plain entries, a typed arrow, a generic arrow (which starts like an angle cast), and a
    // cast INSIDE a handler body, which is the handler's own business.
    expect(entry(`{ 'shop/add': addOp, 'shop/b': async (ctx, i: { id: string }) => ({ id: i.id }) }`)).toEqual([]);
    expect(entry(`{ 'shop/add': <T,>(ctx, i: T) => i }`)).toEqual([]);
    expect(entry(`{ 'shop/add': async (ctx, i) => (i as { id: string }).id }`)).toEqual([]);
    expect(entry(`OPERATIONS`, `const OPERATIONS = { 'shop/add': addOp };`)).toEqual([]);
  });

  it('fires on a whole-map cast one hop away — a named map, the shorthand, an angle bracket (#2155 review)', () => {
    expect(rules(lint(registers(`operations,`, `const operations = OPERATIONS as never;`)))).toEqual(['R11']);
    expect(rules(lint(registers(`operations: FORGED,`, `const FORGED = OPERATIONS as never;`)))).toEqual(['R11']);
    expect(rules(lint(registers(`operations: <never>OPERATIONS,`)))).toEqual(['R11']);
    expect(rules(lint(registers(`...operationsFor(shopOperations)(<never>OPERATIONS),`)))).toEqual(['R11']);
    // Twins: the same names, uncast.
    expect(lint(registers(`operations,`, `const operations = bound.operations;`))).toEqual([]);
    expect(lint(registers(`operations: FORGED,`, `const FORGED = bound.operations;`))).toEqual([]);
  });

  it('follows a name carrying `$`, which is an identifier character and a regex anchor (#2155 review)', () => {
    expect(rules(lint(registers(`operations: $ops,`, `const $ops = OPERATIONS as never;`)))).toEqual(['R11']);
    expect(rules(lint(registers(`operations: ops$,`, `const ops$ = OPERATIONS as never;`)))).toEqual(['R11']);
    expect(rules(lint(registers(`...operationsFor(shopOperations)($ops),`, `const $ops = { 'shop/add': addOp as never };`)))).toEqual(['R11']);
    // Twins: the same names, uncast — and a longer name sharing the prefix is not the one followed.
    expect(lint(registers(`operations: $ops,`, `const $ops = bound.operations;`))).toEqual([]);
    expect(lint(registers(`operations: ops$,`, `const ops$x = OPERATIONS as never; const ops$ = bound.operations;`))).toEqual([]);
  });

  it('fires on a cast TO the bound value anywhere in module code (#2155 review)', () => {
    const anywhere = (top: string) => rules(lint(registers(`...bound,`, top)));
    expect(anywhere(`const FORGED = { handlers: {} } as unknown as BoundOperations;`)).toEqual(['R11']);
    expect(anywhere(`const F = <BoundOperations>{ handlers: {} };`)).toEqual(['R11']);
    expect(anywhere(`const F = raw as ModuleRegistration['operations'];`)).toEqual(['R11']);
    expect(anywhere(`const F = raw as ModuleRegistration<[E]>["operations"];`)).toEqual(['R11']);
    // Twins: naming the type is not casting to it.
    expect(anywhere(`const keep: BoundOperations = bound.operations; type Ops = ModuleRegistration['operations'];`)).toEqual([]);
  });

  it('fires on a cast of the operations: value, anchored at the key', () => {
    const violations = lint(registers(`operations: { 'shop/add': addOp } as never,`));
    expect(rules(violations)).toEqual(['R11']);
    expect(violations[0]!.line).toBe(7);
    expect(rules(lint(registers(`operations: (OPERATIONS as ModuleRegistration['operations']),`)))).toEqual(['R11']);
    expect(rules(lint(registers(`operations: OPERATIONS as any }`)))).toEqual(['R11']);
  });

  it('fires on a cast of either binder\'s handler argument', () => {
    expect(rules(lint(registers(`...operationsFor(shopOperations)(OPERATIONS as never),`)))).toEqual(['R11']);
    expect(rules(lint(registers(`...operationsFor(shopOperations)({ 'shop/add': addOp } as any),`)))).toEqual(['R11']);
    expect(rules(lint(registers(`...undeclaredOperations('why', OPERATIONS as never),`)))).toEqual(['R11']);
  });

  it('does not read a cast of the DECLARATION as a cast of the map', () => {
    // The declaration argument is the binder's own business: inferring `Ops` from it is the
    // point, and a cast there loosens the declaration rather than the join.
    expect(lint(registers(`...operationsFor(shopOperations as typeof shopOperations)(OPERATIONS),`))).toEqual([]);
  });

  it('is not fooled by `as` in a string, a comment or an identifier', () => {
    expect(lint(registers(`operations: pick(OPERATIONS, 'as never'), // as never\n`))).toEqual([]);
    expect(lint(registers(`operations: aliases,`))).toEqual([]);
  });

  it('takes the reviewable hatch', () => {
    const root = registers(`
        // boundary-lint-allow R11 — a fixture that exists to prove the host refuses this
        operations: OPERATIONS as never,
        // boundary-lint-end R11
    `);
    expect(lint(root)).toEqual([]);
  });
});

describe('config', () => {
  it('honours explicit packages and externals', () => {
    const root = project({
      'package.json': VERTICAL_PKG,
      'boundary-lint.config.json': JSON.stringify({
        packages: [{ name: '@acme/thing', src: 'lib' }],
        externals: ['vendor/engine-thing'],
      }),
      'vendor/engine-thing/package.json': JSON.stringify({ name: '@acme/engine-thing' }),
      'vendor/engine-thing/dist/index.js': 'export const m = { sql: `CREATE TABLE thing_rows (id TEXT);` };',
      'lib/module.ts': `export function f(ctx) { return ctx.sql.query('SELECT * FROM thing_rows'); }`,
    });

    const violations = lint(root);
    expect(rules(violations)).toEqual(['R5']);
    expect(violations[0]!.message).toContain('@acme/engine-thing');
  });
});

// ---------------------------------------------------------------------------
// The scanner as PUBLIC API. `maskSource` is exported, and the CLI's unserved-UI
// preflight (#1209) reads import specifiers through it: it matches against the
// masked copy and then slices the text back out of the ORIGINAL at those offsets.
// That only works while the mask is offset-preserving and leaves the quotes
// standing, so those two properties are pinned here rather than left to the
// callers that happen to depend on them.
// ---------------------------------------------------------------------------

describe('maskSource', () => {
  it('preserves length, offsets and newlines', () => {
    const src = [
      "// import { ASSETS } from './assets.generated.js';",
      "import { ASSETS } from './assets.generated.js';",
      '/* a block\n   comment */',
      'export const re = /["\']/;',
    ].join('\n');
    const masked = maskSource(src);

    expect(masked).toHaveLength(src.length);
    expect(masked.split('\n')).toHaveLength(src.split('\n').length);
    for (let i = 0; i < src.length; i++) {
      if (src[i] === '\n') expect(masked[i]).toBe('\n');
    }
  });

  it('blanks a comment, a string body and a regex body — but not the quotes', () => {
    const src = "import { A } from './a.js'; // from './b.js'\nconst s = \"from './c.js'\";\n";
    const masked = maskSource(src);

    // The quotes stand where they stood, so a specifier is still locatable…
    const m = /(?<![.$\w])from\s*(['"])\s*?\1/.exec(masked);
    expect(m).not.toBeNull();
    const open = m!.index + m![0].indexOf(m![1]!);
    expect(src.slice(open + 1, m!.index + m![0].length - 1)).toBe('./a.js');

    // …and it is the only one: the comment's `from` and the string's are both gone.
    expect([...masked.matchAll(/(?<![.$\w])from/g)]).toHaveLength(1);
  });

  it('blanks a regex body whole, so a quote inside one cannot open a string', () => {
    const src = "export const f = () => { return /import '\\.\\/assets\\.generated\\.js'/; };\n";
    const masked = maskSource(src);

    expect(masked).not.toContain("'");
    expect(masked).not.toContain('import ');
  });
});

describe('R10 — the deployed worker mounts invocationLog first (#1746)', () => {
  const MOUNTED = "app.use('*', invocationLog<Env>({ routerSecret: (env) => env.ROUTER_SECRET }));";
  const vertical = (worker: string, extra: Record<string, string> = {}, slug: string | null = 'acme/widgets') =>
    project({
      'package.json': JSON.stringify({ name: 'acme-widgets', ...(slug ? { substrat: { slug } } : {}) }),
      'src/module.ts': 'export const mod = {};\n',
      'src/worker.ts': worker,
      ...extra,
    });
  const r10 = (vs: Violation[]) => vs.filter((v) => v.rule === 'R10');

  it('passes a worker that mounts it first, with a routerSecret — one line or several', () => {
    expect(r10(lint(vertical(`const app = new Hono<{ Bindings: Env }>();\n${MOUNTED}\napp.get('/x', h);\n`)))).toEqual([]);
    const multi = "const app = new Hono();\napp.use(\n  '*',\n  invocationLog<Env>({\n    routerSecret: (env) => env.ROUTER_SECRET,\n  }),\n);\napp.get('/x', h);\n";
    expect(r10(lint(vertical(multi)))).toEqual([]);
  });

  it('flags a worker that never mounts it — its dashboard logs would stay empty', () => {
    const vs = r10(lint(vertical("const app = new Hono();\napp.get('/health', h);\n")));
    expect(vs).toEqual([
      expect.objectContaining({ file: 'src/worker.ts', rule: 'R10', message: expect.stringContaining('logs stay empty') }),
    ]);
  });

  it('flags a mount below a route, which Hono does not wrap', () => {
    const vs = r10(lint(vertical(`const app = new Hono();\napp.get('/x', h);\n${MOUNTED}\n`)));
    expect(vs[0]?.message).toMatch(/AFTER/);
  });

  it.each([
    ['a helper that mounts routes (#3526)', 'door.mount(app);', MOUNTED],
    ['a generic helper spread over lines', 'mountPlatformSurface<Env>(app, {\n  hostFor,\n});', MOUNTED],
    ['the app inside an object argument', 'register({ routes, app });', MOUNTED],
    ['a basePath of the app', "mount(app.basePath('/api'));", MOUNTED],
    ['the app after an arrow argument', 'mount((c) => c.text(name), app);', MOUNTED],
    ['a helper, with no mount anywhere', 'mountOperations(app, operations, stub);', ''],
  ])('flags %s above the mount', (_name, call, mount) => {
    const vs = r10(lint(vertical(`const app = new Hono();\n${call}\n${mount}\n`)));
    expect(vs[0]?.message).toContain(`\`${call.split('\n')[0]}\` (a call handed \`app\``);
  });

  it('passes what only mentions the app above the mount, and a helper below it', () => {
    const above = [
      '// door.mount(app) goes below',
      "const hint = 'mount(app)';",
      'function wire(app: Hono) {}',
      'const later = (app) => app;',
      'if (app) {}',
      'serve({ fetch: app.fetch });',
      'configure({ app: other }, options.app);',
      'configure(options. app);',
      'const wrapped = decorate((app: Hono) => app);',
    ].join('\n');
    expect(r10(lint(vertical(`const app = new Hono();\n${above}\n${MOUNTED}\ndoor.mount(app);\n`)))).toEqual([]);
  });

  it('flags a mount with no routerSecret, which verifies nothing and writes nothing', () => {
    const vs = r10(lint(vertical("const app = new Hono();\napp.use('*', invocationLog());\napp.get('/x', h);\n")));
    expect(vs[0]?.message).toMatch(/routerSecret/);
  });

  it('follows the entry into the file that builds the app', () => {
    const worker = "import { app } from './app.js';\nexport default app;\n";
    const vs = r10(lint(vertical(worker, { 'src/app.ts': "export const app = 1;\nconst app = new Hono();\napp.get('/x', h);\n" })));
    expect(vs.map((v) => v.file)).toEqual(['src/app.ts']);
  });

  it('follows an extensionless import to the file that builds the app', () => {
    const worker = "import { app } from './app';\nexport default app;\n";
    const vs = r10(lint(vertical(worker, { 'src/app.ts': "const app = new Hono();\napp.get('/x', h);\n" })));
    expect(vs.map((v) => v.file)).toEqual(['src/app.ts']);
  });

  it('follows an explicit .ts import without doubling the suffix into app.ts.ts', () => {
    const worker = "import { app } from './app.ts';\nexport default app;\n";
    const vs = r10(lint(vertical(worker, { 'src/app.ts': "const app = new Hono();\napp.get('/x', h);\n" })));
    expect(vs.map((v) => v.file)).toEqual(['src/app.ts']);
  });

  it('follows a directory import to its index.ts', () => {
    const worker = "import { app } from './routes';\nexport default app;\n";
    const vs = r10(lint(vertical(worker, { 'src/routes/index.ts': "const app = new Hono();\napp.get('/x', h);\n" })));
    expect(vs.map((v) => v.file)).toEqual(['src/routes/index.ts']);
  });

  it('flags an exported app builder with no mount — the shape src/app.ts + worker.ts uses', () => {
    const worker = "import { app } from './app.js';\nexport default app;\n";
    const vs = r10(lint(vertical(worker, { 'src/app.ts': "export const app = new Hono<{ Bindings: Env }>();\napp.get('/x', h);\n" })));
    expect(vs).toEqual([
      expect.objectContaining({ file: 'src/app.ts', rule: 'R10', message: expect.stringContaining('logs stay empty') }),
    ]);
  });

  it('passes an exported app builder that mounts it first', () => {
    const worker = "import { app } from './app.js';\nexport default app;\n";
    const vs = r10(lint(vertical(worker, { 'src/app.ts': `export const app = new Hono<{ Bindings: Env }>();\n${MOUNTED}\napp.get('/x', h);\n` })));
    expect(vs).toEqual([]);
  });

  it('leaves a node-only server harness alone — no router is in front of it', () => {
    const vs = r10(
      lint(vertical(`const app = new Hono();\n${MOUNTED}\napp.get('/x', h);\n`, { 'src/server.ts': "const app = new Hono();\napp.get('/x', h);\n" })),
    );
    expect(vs).toEqual([]);
  });

  it.each([
    ['runtimeNeeds declares', { runtimeNeeds: { entry: 'src/worker.generated.ts' } }, {}],
    // #3524: what `substrat push` deploys when there is no runtimeNeeds; a commented line is no `main`.
    ['an authored wrangler.jsonc names', {}, { 'wrangler.jsonc': '{\n  // "main": "src/worker.ts",\n  "main": "src/worker.generated.ts"\n}\n' }],
    // Parsed, not matched: a `main` in a block comment is not read, and one line is a config too.
    ['a wrangler.jsonc names past a block comment', {}, { 'wrangler.jsonc': '{\n  /*\n  "main": "src/worker.ts",\n  */\n  "main": "src/worker.generated.ts", // "/*" in a string: "a/*b"\n}\n' }],
    ['a one-line wrangler.jsonc names', {}, { 'wrangler.jsonc': '{ "name": "acme", "main": "src/worker.generated.ts", }' }],
  ])('reads the entry %s, such as a generated one, in place of src/worker.ts', (_case, substrat, extra) => {
    const vs = r10(
      lint(
        project({
          'package.json': JSON.stringify({ name: 'acme-widgets', substrat: { slug: 'acme/widgets', ...substrat } }),
          'src/module.ts': 'export const mod = {};\n',
          'src/worker.generated.ts': "const app = new Hono();\napp.get('/x', h);\n",
          ...extra,
        }),
      ),
    );
    expect(vs.map((v) => v.file)).toEqual(['src/worker.generated.ts']);
  });

  // One entry, however it is spelled, so a caller comparing it with `substrat.entry.out` agrees (#3524).
  it.each([
    ['./src/worker.generated.ts', 'src/worker.generated.ts'],
    ['src/./worker.generated.ts', 'src/worker.generated.ts'],
    ['src\\worker.generated.ts', 'src/worker.generated.ts'],
    ['../elsewhere/worker.ts', 'src/worker.ts'],
    ['src/../../worker.ts', 'src/worker.ts'],
    ['/abs/worker.ts', 'src/worker.ts'],
  ])('deployedEntryOf reads %s as %s', (entry, expected) => {
    expect(deployedEntryOf('/nowhere', { runtimeNeeds: { entry } })).toBe(expected);
  });

  // #3525: the keys of `substrat.entry` that nothing reads, and connectors its entry does not mount.
  const CONNECTORS = { 'src/connectors.ts': "// export const x = defineConnectors({})\nexport const connectors: VerticalConnectors = defineConnectors({});\n" };
  it.each([
    ['every known key', { entry: { out: 'x', people: { resolve: 'm/r' }, signUp: { role: 'member' }, connectors: true }, connectors: 'src/c.ts' }, {}, []],
    ['a key one letter short', { entry: { connector: true } }, {}, [/^substrat\.entry\.connector is not a key.*`connectors`\.$/]],
    ['a key in another case', { entry: { Connectors: true } }, {}, [/^substrat\.entry\.Connectors is not a key.*`connectors`\.$/]],
    ['a key of signUp and of people', { entry: { signUp: { role: 'm', admit: 'a/b' }, people: { resolves: 'm/r' } } }, {},
      [/entry\.people\.resolves.*`resolve`/, /entry\.signUp\.admit .*`admits`/]],
    ['connectors a push reads and the entry does not mount', { entry: { out: 'x' }, connectors: 'src/c.ts' }, {},
      [/substrat\.connectors names src\/c\.ts, and the generated entry does not mount its connectors.*501.*set substrat\.entry\.connectors to true/]],
    ['connectors exported and named nowhere', { entry: { out: 'x' } }, CONNECTORS,
      [/src\/connectors\.ts exports connectors.*set substrat\.connectors to "src\/connectors\.ts" and substrat\.entry\.connectors to true/]],
    ['connectors only a comment defines', { entry: { out: 'x' } }, { 'src/a.ts': '// export const c = defineConnectors({})\n' }, []],
    ['connectors beside a routes facet, which can mount none', { entry: { routesFacet: true }, connectors: 'src/c.ts' }, {}, [/routesFacet can mount none\.$/]],
    ['no generated entry', { connectors: 'src/c.ts' }, CONNECTORS, []],
  ])('entryWarnings on %s', (_, substrat, files, expected) => {
    const said = entryWarnings(project(files as Record<string, string>), substrat);
    expect(said).toEqual(expected.map((re) => expect.stringMatching(re)));
  });

  it('does not apply to a package that declares no slug — it is not deployed', () => {
    expect(r10(lint(vertical("const app = new Hono();\napp.get('/x', h);\n", {}, null)))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// R12 — a list is one parameter, not one per value (#2248)
// ---------------------------------------------------------------------------

describe('R12 — a hand-built IN list of placeholders', () => {
  /** A standalone vertical whose module is `lines`, written as plain strings so `${` stays literal. */
  const r12 = (lines: string[], extra: Record<string, string> = {}): Violation[] =>
    lint(project({ 'package.json': VERTICAL_PKG, 'src/module.ts': lines.join('\n'), ...extra })).filter((v) => v.rule === 'R12');

  it('fires on the shape that failed in production, anchored at the IN, naming the helper', () => {
    const vs = r12([
      'export function bump(ctx, ids) {',
      '  ctx.sql.exec(',
      "    `UPDATE acme_items SET n = n + 1 WHERE id IN (${ids.map(() => '?').join(', ')})`,",
      '    ids,',
      '  );',
      '}',
    ]);
    expect(vs).toEqual([
      expect.objectContaining({ file: 'src/module.ts', line: 3, rule: 'R12', message: expect.stringContaining('inList(values)') }),
    ]);
  });

  it('fires on every spelling of the placeholder: fill, Array.from, repeat, double quotes, NOT IN', () => {
    const vs = r12([
      "const a = (ids) => `SELECT * FROM t WHERE id IN (${Array(ids.length).fill('?').join(',')})`;",
      "const b = (ids) => `SELECT * FROM t WHERE id IN (${Array.from({ length: ids.length }, () => \"?\").join(',')})`;",
      "const c = (ids) => `SELECT * FROM t WHERE id in ( ${'?, '.repeat(ids.length - 1)}? )`;",
      "const d = (ids) => `SELECT * FROM t WHERE id NOT IN (${ids.map(() => `?`).join(',')})`;",
    ]);
    expect(vs.map((v) => v.line)).toEqual([1, 2, 3, 4]);
  });

  it('follows a local name one hop to the placeholders it was built from', () => {
    const vs = r12([
      'export function q(ctx, uris) {',
      "  const placeholders = uris.map(() => '?').join(', ');",
      '  return ctx.sql.query(`SELECT 1 FROM t WHERE u IN (${placeholders})`, uris);',
      '}',
    ]);
    expect(vs.map((v) => v.line)).toEqual([3]);
  });

  it('fires when placeholders precede the interpolation: `?${…}` and `?, ${…}` (#2260 review)', () => {
    const vs = r12([
      "const a = (ids) => `SELECT * FROM t WHERE id IN (?${',?'.repeat(ids.length - 1)})`;",
      "const b = (ids) => `SELECT * FROM t WHERE id IN (?, ${ids.slice(1).map(() => '?').join(', ')})`;",
    ]);
    expect(vs.map((v) => v.line)).toEqual([1, 2]);
  });

  it('fires on numbered placeholders, `?${i + 1}` per value', () => {
    const vs = r12(["const q = (ids) => `SELECT * FROM t WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(',')})`;"]);
    expect(vs.map((v) => v.line)).toEqual([1]);
  });

  it('follows a helper defined in the same file, arrow or function', () => {
    const vs = r12([
      "const marks = (n) => Array(n).fill('?').join(',');",
      "function slots(n) { return Array.from({ length: n }, () => '?').join(', '); }",
      'const a = (ids) => `SELECT * FROM t WHERE id IN (${marks(ids.length)})`;',
      'const b = (ids) => `SELECT * FROM t WHERE id IN (${slots(ids.length)})`;',
    ]);
    expect(vs.map((v) => v.line)).toEqual([3, 4]);
  });

  it('follows names more than one hop, and a placeholder held in a constant', () => {
    const vs = r12([
      "const Q = '?';",
      'export function f(ctx, ids) {',
      '  const q = ids.map(() => Q);',
      "  const p = q.join(',');",
      '  return ctx.sql.query(`SELECT * FROM t WHERE id IN (${p})`, ids);',
      '}',
    ]);
    expect(vs.map((v) => v.line)).toEqual([5]);
  });

  it('fires on plain concatenation, single-quoted or template', () => {
    const vs = r12([
      "const a = (ids) => 'SELECT * FROM t WHERE id IN (' + ids.map(() => '?').join(',') + ')';",
      "const b = (ids) => `SELECT * FROM t WHERE id IN (` + ids.map(() => '?').join(',') + ')';",
    ]);
    expect(vs.map((v) => v.line)).toEqual([1, 2]);
  });

  it('twin: a subquery string with its own `?`s, a JOIN, `?.` / `??` and a concatenated constant are not lists', () => {
    expect(
      r12([
        // ticket0's erasure hook: a subquery whose two `?` are fixed, interpolated after `IN (`.
        "const contactIds = 'SELECT id FROM c WHERE id = ? OR principal = ?';",
        'const conversations = `SELECT id FROM v WHERE contact_id IN (${contactIds})`;',
        'const sub = (x) => `SELECT 1 FROM m WHERE id IN (SELECT id ${x})`;',
        "const join = (t) => `SELECT * FROM a JOIN (${t.map(() => '?').join(',')}) b`;",
        'const opt = (o) => `SELECT * FROM t WHERE k IN (${o?.list ?? STATES})`;',
        "const cat = 'SELECT * FROM t WHERE state IN (' + STATES + ')';",
        // The quote after `IN (` is inside another string, so nothing is concatenated there.
        `const doc = 'write IN (" + ids.map(() => "?") + ") and it breaks';`,
      ]),
    ).toEqual([]);
  });

  it('resolves a name to the declaration in scope, not the first one in the file (#2260 round 2)', () => {
    expect(
      r12([
        'function a(ctx) {',
        '  // boundary-lint-allow R12 — two fixed slots',
        "  const p = ['?', '?'].join(',');",
        '  return ctx.sql.query(`SELECT * FROM t WHERE id IN (${p})`, [1, 2]);',
        '  // boundary-lint-end R12',
        '}',
        'function b(ctx) {',
        "  const p = STATES.map((s) => `'${s}'`).join(',');",
        '  return ctx.sql.query(`SELECT * FROM t WHERE state IN (${p})`);',
        '}',
      ]),
    ).toEqual([]);
  });

  it('a declaration inside another block is out of scope at the use', () => {
    expect(
      r12([
        "import { p } from './sql-pieces';",
        'function a(ctx) {',
        '  // boundary-lint-allow R12 — two fixed slots',
        "  const p = ['?', '?'].join(',');",
        '  return ctx.sql.query(`SELECT * FROM t WHERE id IN (${p})`, [1, 2]);',
        '  // boundary-lint-end R12',
        '}',
        'export const b = (ctx) => ctx.sql.query(`SELECT * FROM t WHERE state IN (${p})`);',
      ]),
    ).toEqual([]);
  });

  it('of two declarations in scope, the nearest one before the use is the one used', () => {
    expect(
      r12([
        '// boundary-lint-allow R12 — two fixed slots, for the statement below',
        "const p = ['?', '?'].join(',');",
        'export const a = (ctx) => ctx.sql.query(`SELECT * FROM t WHERE id IN (${p})`, [1, 2]);',
        '// boundary-lint-end R12',
        'export function b(ctx) {',
        "  const p = STATES.map((s) => `'${s}'`).join(',');",
        '  return ctx.sql.query(`SELECT * FROM t WHERE state IN (${p})`);',
        '}',
      ]),
    ).toEqual([]);
  });

  it('a parameter shadows a same-named constant outside it', () => {
    expect(
      r12([
        "const ids = ['?'];",
        'export function f(ctx, ids) {',
        "  return ctx.sql.query(`SELECT * FROM t WHERE id IN (${ids.map((i) => `'${i}'`).join(',')})`);",
        '}',
        "export const g = (ctx, ids) => ctx.sql.query(`SELECT * FROM t WHERE id IN (${ids.map((i) => `'${i}'`).join(',')})`);",
      ]),
    ).toEqual([]);
  });

  it('ends a statement at a line break in code written without semicolons', () => {
    expect(
      r12([
        'export function g(ctx, flag) {',
        "  const p = STATES.join(',')",
        "  const suffix = flag ? '?' : ''",
        '  return ctx.sql.query(`SELECT * FROM t WHERE state IN (${p})` + suffix)',
        '}',
        "const sql = 'SELECT * FROM t WHERE state IN (' + STATES + ')'",
        "const mark = '?'",
      ]),
    ).toEqual([]);
  });

  it('a non-null `!` or a type argument closing a line is not an operator that continues it (#2260 round 3)', () => {
    expect(
      r12([
        'export function n(ctx, m, k, flag) {',
        '  const p = m.get(k)!',
        "  const s = flag ? '?' : ''",
        '  return ctx.sql.query(`SELECT * FROM t WHERE id IN (${p})` + s)',
        '}',
        'export function o(ctx, k, flag) {',
        '  const p = k as Array<string>',
        "  const s = flag ? '?' : ''",
        '  return ctx.sql.query(`SELECT * FROM t WHERE id IN (${p})` + s)',
        '}',
      ]),
    ).toEqual([]);
  });

  it('twin: an arrow, or a spaced comparison, closing a line does continue it', () => {
    const vs = r12([
      'const marks = (n) =>',
      "  Array(n).fill('?').join(',')",
      'export const a = (ctx, ids) => ctx.sql.query(`SELECT * FROM t WHERE id IN (${marks(ids.length)})`, ids)',
      'export function b(ctx, ids, big) {',
      '  const p = ids.length >',
      "    big ? ids.map(() => '?').join(',') : ''",
      '  return ctx.sql.query(`SELECT * FROM t WHERE id IN (${p})`, ids)',
      '}',
    ]);
    expect(vs.map((v) => v.line)).toEqual([3, 7]);
  });

  it('twin: a statement continued on the next line is still one statement', () => {
    const vs = r12([
      'export function h(ctx, ids) {',
      '  const p = ids',
      "    .map(() => '?')",
      "    .join(',')",
      '  return ctx.sql.query(`SELECT * FROM t WHERE id IN (${p})`, ids)',
      '}',
    ]);
    expect(vs.map((v) => v.line)).toEqual([5]);
  });

  it('twin: a line break inside a template literal does not end the statement', () => {
    const vs = r12([
      'export function m(ctx, ids) {',
      '  const ph = `',
      "    ${ids.map(() => '?').join(', ')}`",
      '  return ctx.sql.query(`SELECT * FROM t WHERE id IN (${ph})`, ids)',
      '}',
    ]);
    expect(vs.map((v) => v.line)).toEqual([4]);
  });

  it('twin: a condition naming the list is not a parameter list that shadows it', () => {
    const vs = r12([
      'export function k(ctx, ids) {',
      "  const ph = ids.map(() => '?').join(',');",
      '  if (ph) {',
      '    return ctx.sql.query(`SELECT * FROM t WHERE id IN (${ph})`, ids);',
      '  }',
      '}',
    ]);
    expect(vs.map((v) => v.line)).toEqual([4]);
  });

  it('ends a concatenated list at the literal that closes it', () => {
    expect(r12(["const q = 'SELECT * FROM t WHERE s IN (' + STATES + ') AND x = ' + '?';"])).toEqual([]);
  });

  it('twin: the helper passes — IN stays visible, and the list is one parameter', () => {
    expect(
      r12([
        "import { inList } from '@substrat-run/contracts';",
        'export function bump(ctx, ids) {',
        '  const list = inList(ids);',
        '  ctx.sql.exec(`UPDATE acme_items SET n = n + 1 WHERE id IN ${list.sql}`, list.params);',
        '}',
      ]),
    ).toEqual([]);
  });

  it('twin: a VALUES row, a written-out IN (?, ?), and a constant interpolation are not lists that grow', () => {
    expect(
      r12([
        "const insert = (cols) => `INSERT INTO t VALUES (${cols.map(() => '?').join(', ')})`;",
        "const pair = 'SELECT * FROM t WHERE id IN (?, ?)';",
        "const STATES = `'open', 'pending'`;",
        'const open = `SELECT * FROM t WHERE state IN (${STATES})`;',
        "const flag = (x) => `SELECT * FROM t WHERE k IN (${x === 'a' ? 'b' : 'c'})`;",
      ]),
    ).toEqual([]);
  });

  it('twin: prose in a comment and a plain string are not templates', () => {
    expect(
      r12([
        "// never write IN (${ids.map(() => '?').join(', ')}) — see inList",
        "const doc = 'IN (${ids.map(() => \"?\")})';",
      ]),
    ).toEqual([]);
  });

  it('a fixed, short list opts out in a reviewable block, and only inside it', () => {
    const vs = r12([
      '// boundary-lint-allow R12 — two move types, fixed by the kernel',
      "const a = `SELECT 1 FROM t WHERE type NOT IN (${MOVES.map(() => '?').join(', ')})`;",
      '// boundary-lint-end R12',
      "const b = `SELECT 1 FROM t WHERE type NOT IN (${MOVES.map(() => '?').join(', ')})`;",
    ]);
    expect(vs.map((v) => v.line)).toEqual([4]);
  });

  it('is module code only — a harness file and a test are not walked for it', () => {
    expect(
      r12([], {
        'src/seed.ts': "export const q = (ids) => `SELECT 1 FROM t WHERE id IN (${ids.map(() => '?').join(',')})`;",
        'test/module.test.ts': "export const q = (ids) => `SELECT 1 FROM t WHERE id IN (${ids.map(() => '?').join(',')})`;",
      }),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// R13 — CSV is written by csvTable, never joined by hand (#3017's eval)
// ---------------------------------------------------------------------------

describe('R13 — a CSV joined by hand', () => {
  /** A standalone vertical whose module is `lines`, written as plain strings so `${` stays literal. */
  const r13 = (lines: string[], extra: Record<string, string> = {}): Violation[] =>
    lint(project({ 'package.json': VERTICAL_PKG, 'src/module.ts': lines.join('\n'), ...extra })).filter((v) => v.rule === 'R13');

  /** The export every build in the eval wrote: RFC 4180 quoting, no formula guard. */
  const EVAL_SHAPE = [
    "const csvCell = (v: string): string => (/[\",\\n\\r]/.test(v) ? `\"${v.replace(/\"/g, '\"\"')}\"` : v);",
    'export const ops = {',
    "  'crm/export-contacts': async (ctx, input) => {",
    "    const rows = ctx.sql.query('SELECT name, email FROM crm_contacts');",
    "    const lines = ['name,email'];",
    '    for (const r of rows) {',
    "      lines.push([r.name, r.email].map(csvCell).join(','));",
    '    }',
    "    return { csv: lines.join('\\n') + '\\n' };",
    '  },',
    '};',
  ];

  it('fires on the export the eval builds shipped, anchored at the join, naming the helper', () => {
    expect(r13(EVAL_SHAPE)).toEqual([
      expect.objectContaining({ file: 'src/module.ts', line: 7, rule: 'R13', message: expect.stringContaining('csvTable(header, rows)') }),
    ]);
  });

  it('fires on every spelling of a comma join: .join(), a + concatenation, a template', () => {
    const vs = r13([
      'export function exportCsv(ctx, rows) {',
      '  const a = rows.map((r) => [r.name, r.email].join());',
      "  const b = rows.map((r) => r.name + ',' + r.email);",
      '  const c = rows.map((r) => `${r.name},${r.email}`);',
      "  return { a, b, c };",
      '}',
    ]);
    expect(vs.map((v) => v.line)).toEqual([2, 3, 4]);
  });

  it('judges a join by the outermost function holding it, and reads a handler key on its line', () => {
    const vs = r13([
      'export const ops = {',
      "  'crm/export-csv': async (ctx, input) => {",
      "    return { text: input.rows.map((r) => { return r.join(','); }).join('\\n') };",
      '  },',
      '};',
    ]);
    expect(vs.map((v) => v.line)).toEqual([3]);
  });

  it('twin: a comma join in a function that never says CSV passes, beside one that does', () => {
    expect(
      r13([
        "export function tagsOf(row) { return row.tags.join(','); }",
        "export const MetricsView = (rows) => { return rows.map((r) => r.k).join(','); };",
        '// a CSV export lives elsewhere: never write rows.join(",") for one',
        'export function exportCsv(ctx) { return { csv: ctx.sql.query("SELECT 1").length }; }',
      ]),
    ).toEqual([]);
  });

  it('twin: a file that uses the helper, named, aliased or through a namespace, is not judged', () => {
    const body = (helper: string): string[] => [
      'export function exportCsv(ctx, rows) {',
      `  return { csv: ${helper}(['name', 'tags'], rows.map((r) => [r.name, r.tags.join(',')])) };`,
      '}',
    ];
    expect(r13(["import { csvTable } from '@substrat-run/contracts';", ...body('csvTable')])).toEqual([]);
    expect(r13(["import { z, csvTable as table } from '@substrat-run/contracts';", ...body('table')])).toEqual([]);
    expect(r13(["import * as c from '@substrat-run/contracts';", ...body('c.csvTable')])).toEqual([]);
    // Cells `csvCell` guarded may be joined: that is the row it was made for.
    expect(r13(["import { csvCell } from '@substrat-run/contracts';", ...EVAL_SHAPE.slice(1)])).toEqual([]);
  });

  it('twin: an import of the helper that nothing uses, or a local one of the same name, does not count', () => {
    expect(r13(["import { csvTable } from '@substrat-run/contracts';", ...EVAL_SHAPE]).map((v) => v.line)).toEqual([8]);
    expect(r13(['const csvTable = (rows) => rows;', 'csvTable([]);', ...EVAL_SHAPE]).map((v) => v.line)).toEqual([9]);
  });

  it('twin: a constant header, and a comma inside a string, are not cells joined', () => {
    expect(
      r13([
        "const HEADER = ['name', 'email'];",
        'export function exportCsv(ctx) {',
        "  const head = HEADER.join(',');",
        `  const doc = "write rows.join(',') + ',' and \`\${a},\${b}\` by hand";`,
        '  return { csv: head + doc };',
        '}',
      ]),
    ).toEqual([]);
  });

  it('a join that is not a CSV row opts out in a reviewable block, and only inside it', () => {
    const vs = r13([
      'export function importCsv(ctx, input) {',
      '  // boundary-lint-allow R13 — the expected header, echoed in an error',
      "  const expected = input.columns.join(',');",
      '  // boundary-lint-end R13',
      "  return { csv: input.rows.map((r) => r.join(',')) , expected };",
      '}',
    ]);
    expect(vs.map((v) => v.line)).toEqual([5]);
  });

  it('is module code only — a harness file and a test are not walked for it', () => {
    const shape = "export const toCsv = (rows) => rows.map((r) => r.join(',')).join('\\n');";
    expect(r13([], { 'src/seed.ts': shape, 'test/module.test.ts': shape })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// R14 — an app's pages call its own API through the generated client (D-95)
// ---------------------------------------------------------------------------

describe('R14 — a hand-written call to the app’s own API', () => {
  const declaring = (out = 'app/src/api.generated.ts') =>
    JSON.stringify({ name: '@acme/desk', type: 'module', substrat: { client: { model: 'spec/model.ts', operations: 'ops', out, name: 'Desk' } } });
  const r14 = (files: Record<string, string>) => lint(project({ 'src/module.ts': 'export {};\n', ...files })).filter((v) => v.rule === 'R14');

  it('refuses fetch, a socket and an event stream to /api in an app that declares a client, and reads nothing else', () => {
    const found = r14({
      'package.json': declaring(),
      'app/src/screens.ts': [
        "const a = await fetch('/api/tickets');",
        'const b = new WebSocket(`/api/live?x=1`);',
        "const c = new EventSource('/api/stream');",
        "// fetch('/api/in-a-comment') is prose, not a call",
        'const d = await fetch(url); const e = await fetch("/apiary"); const f = await fetch(\'/auth/login\');',
        "const g = await myfetch('/api/not-fetch');",
      ].join('\n'),
      'app/src/api.generated.ts': "export const x = () => fetch('/api/tickets');\n",
      'app/src/screens.test.ts': "await fetch('/api/tickets');\n",
      'web/src/other.ts': "await fetch('/api/tickets');\n",
    });
    expect(found.map((v) => [v.file, v.line, v.warning])).toEqual([
      ['app/src/screens.ts', 1, undefined],
      ['app/src/screens.ts', 2, undefined],
      ['app/src/screens.ts', 3, undefined],
    ]);
    expect(found[0]!.message).toContain('call it through the client generated in app/src/api.generated.ts');
  });

  it('only warns in an app that declares no client, under app/src', () => {
    const found = r14({ 'package.json': VERTICAL_PKG, 'app/src/main.tsx': "fetch('/api/me');\n" });
    expect(found).toEqual([expect.objectContaining({ file: 'app/src/main.tsx', line: 1, warning: true })]);
    expect(found[0]!.message).toContain('declare `substrat.client`');
  });

  it('reads the source a client is written into, up to its src: web/src for web/src/lib', () => {
    const found = r14({ 'package.json': declaring('web/src/lib/api.generated.ts'), 'web/src/views/List.tsx': "fetch('/api/x');\n" });
    expect(found.map((v) => v.file)).toEqual(['web/src/views/List.tsx']);
  });

  it('admits a call in an allow block that says why, and refuses an allow line with no reason', () => {
    const found = r14({
      'package.json': declaring(),
      'app/src/me.ts': [
        '// boundary-lint-allow R14 /api/me is the host’s session read, not a declared operation',
        "const me = await fetch('/api/me');",
        '// boundary-lint-end R14',
        '// boundary-lint-allow R14 —',
        "const other = await fetch('/api/other');",
        '// boundary-lint-end R14',
      ].join('\n'),
    });
    expect(found.map((v) => [v.line, v.message.slice(0, 40)])).toEqual([[4, '`boundary-lint-allow R14` says no reason']]);
  });
});
