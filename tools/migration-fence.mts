/**
 * Every migration in the repo, replayed against a scope that holds data, through the kernel's
 * own data-loss fence (#115).
 *
 * The fence refuses, at apply, an authored migration that loses rows or values a scope holds and
 * does not declare it (`packages/kernel/src/migration-fence.ts`). In a scope that refusal closes
 * the scope until a fixed version ships, which is the right answer for data and the wrong place
 * to learn it. This gate asks the same question in the pull request that adds the migration: it
 * replays each vertical's modules in the order its host registers them, and before every
 * migration it gives every table a row with every column holding a value, so every migration
 * meets a populated scope. An undeclared loss is red here, naming the declaration to add.
 *
 * The replay is the kernel's own `replayMigrations` (`packages/kernel/src/migration-replay.ts`),
 * the one `substrat push` runs through a vertical's pinned kernel before upload (#2321), and it
 * judges with `runMigrationStatements` — the function both adapters run — so there is one rule
 * and this is not a copy of it. Kernel-derived DDL runs too, unfenced, as the hosts run it,
 * because a later authored migration may name what it made.
 *
 * Read off the same registrations `lint:permissions` reads: every `demos/*` and `apps/*` that
 * declares `substrat.permissions`, every engine on its own (an engine composed by no vertical is
 * still shipped), and the scaffold template, materialized the way `lint:schedule-sweeper` does.
 *
 * What a synthetic row cannot stand in for, and so what this does not prove: foreign keys are
 * off (a made-up value satisfies no reference), and so are CHECK constraints, so a cascade's
 * loss is the run-time fence's to catch. Each declared move and discard is printed with its
 * reason, which is what a reviewer reads beside the SQL.
 *
 * Exit 0: every migration passes. 1: at least one is refused, or cannot be replayed (each
 * printed). 2: the gate cannot do its job (its self-test, or a registration it cannot load).
 *
 * Needs the build: it imports the kernel, adapter-sqlite and each engine from `dist`.
 */
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { replayMigrations, type SqlMigration, type SqlValue } from '../packages/kernel/dist/index.js';
import { SCOPE_SPINE_DDL } from '../packages/adapter-sqlite/dist/index.js';
import { registrations, type Registration } from './package-registrations.mts';

interface Outcome {
  readonly failures: string[];
  readonly declared: string[];
}

/** Replay one vertical's modules, in order, against a populated in-memory scope. */
export function replay(label: string, modules: readonly Registration[]): Outcome {
  const db = new DatabaseSync(':memory:');
  const outcome = replayMigrations(
    {
      exec: (q) => db.exec(q),
      query: <T>(q: string, p: readonly SqlValue[] = []) => db.prepare(q).all(...(p as never[])) as T[],
      run: (q, p = []) => ({ changes: Number(db.prepare(q).run(...(p as never[])).changes) }),
    },
    modules,
    { spineDdl: SCOPE_SPINE_DDL },
  );
  // In this repository a migration that cannot be replayed is as red as one that is refused: the
  // gate's job is to have judged every one.
  const skipped = outcome.skipped ?? [];
  const stopped = outcome.refused ?? (skipped.some((s) => s.key === outcome.failed?.key) ? undefined : outcome.failed);
  return {
    failures: [
      ...skipped.map((s) => `${label}: ${s.key} could not be replayed on synthetic data: ${s.message}`),
      ...(stopped ? [`${label}: ${stopped.message}`] : []),
      ...(outcome.lostObjects ?? []).map(
        (o) =>
          `${label}: ${o.key} loses the ${o.unique ? 'unique ' : ''}${o.type} ${o.name} on ${o.table}, and no later migration makes it again. ` +
          `Make it again, or say it may go with DROP ${o.type.toUpperCase()} IF EXISTS ${o.name}: in that migration, or in a new one once it has shipped.` +
          // A made-up scope holds one row a table, so no replay can see this.
          (o.unique ? ' Once it has shipped, scopes may hold duplicates: settle them first in that new migration, or the index fails there and closes the scope.' : ''),
      ),
    ],
    declared: outcome.declared.map((line) => `${label}: ${line}`),
  };
}

/** The gate has to tell its own cases apart, or green means nothing. */
function selfTest(): string[] {
  const module = (migrations: SqlMigration[]): Registration => ({ manifest: { id: 'fixture' }, migrations }) as Registration;
  const init = { version: '0001', sql: 'CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT);' };
  const indexed = { ...init, sql: `${init.sql} CREATE INDEX notes_body ON notes (body);` };
  const rebuild = {
    version: '0002',
    sql: 'CREATE TABLE notes_new (id TEXT PRIMARY KEY, body TEXT NOT NULL); INSERT INTO notes_new SELECT * FROM notes; DROP TABLE notes; ALTER TABLE notes_new RENAME TO notes;',
  };
  const cases: [string, SqlMigration[], boolean][] = [
    ['an undeclared drop of a populated table', [init, { version: '0002', sql: 'DROP TABLE notes;' }], true],
    ['the same drop, declared', [init, { version: '0002', sql: 'DROP TABLE notes;', discards: { notes: 'retired' } }], false],
    ['a column lost by rename-as-drop+add', [init, { version: '0002', sql: 'ALTER TABLE notes ADD COLUMN text TEXT; ALTER TABLE notes DROP COLUMN body;' }], true],
    ['a faithful rebuild', [init, rebuild], false],
    ['a rebuild that loses an index', [indexed, rebuild], true],
    ['the same rebuild, making the index again', [indexed, { ...rebuild, sql: `${rebuild.sql} CREATE INDEX notes_body ON notes (body);` }], false],
    ['the same rebuild, dropping the index by name', [indexed, { ...rebuild, sql: `DROP INDEX notes_body; ${rebuild.sql}` }], false],
  ];
  return cases
    .filter(([, migrations, refused]) => (replay('self-test', [module(migrations)]).failures.length > 0) !== refused)
    .map(([what, , refused]) => `${what}: expected ${refused ? 'a refusal' : 'a pass'}`);
}

async function main(): Promise<void> {
  const drift = selfTest();
  if (drift.length > 0) {
    console.error(`migration-fence: the gate no longer tells its own cases apart:\n  ${drift.join('\n  ')}`);
    process.exit(2);
  }
  const failures: string[] = [];
  let migrations = 0;
  for (const { label, modules } of await registrations('migration-fence')) {
    migrations += modules.reduce((n, m) => n + (m.migrations?.length ?? 0), 0);
    const outcome = replay(label, modules);
    failures.push(...outcome.failures);
    for (const line of outcome.declared) console.log(`declared  ${line}`);
  }
  if (failures.length > 0) {
    console.error(`\nmigration-fence: ${failures.length} vertical(s) would lose data a scope holds, or an index or a trigger it relies on:\n`);
    for (const f of failures) console.error(`  ${f}\n`);
    console.error(
      'A loss of data is refused at apply in any scope that holds that data, which closes the scope. A lost\n' +
        'index or trigger is refused only here: a scope applies the migration and runs on without it. Fix the\n' +
        'migration, or declare the loss on it (`moves` / `discards`) for review — see\n' +
        'apps/docs/concepts/deploying.md ("A migration cannot quietly lose data").',
    );
    process.exit(1);
  }
  console.log(`migration-fence: ${migrations} authored migration(s) replayed against populated scopes; none loses undeclared data, an index or a trigger.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
