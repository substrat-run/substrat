import { describe, expect, it } from 'vitest';
import { startEntities } from '../src/entities.js';
import { startModel } from '../src/model.js';
import { startMigrations } from '../src/migrations.js';
import { startManifest } from '../src/manifest.js';

// ============================================================================
// The registry and the migration journal are TWO DESCRIPTIONS OF ONE SCHEMA.
//
// `src/entities.ts` declares the row shape as `ctx.sql` returns it; `0001-init`
// creates the table it returns rows from. Nothing derives one from the other
// yet, so nothing stops them drifting: rename a column in the journal, add its
// migration, and the registry goes stale while `tsc` stays green and every
// scenario assertion above still passes — the declaration would then be wrong
// about the very thing it exists to state.
//
// This is the check that makes that a red build. It is also the one worth
// copying when you replace the bike shop with your own domain: every entity you
// declare should be held to the table it names.
// ============================================================================

const journalSql = startMigrations.map((m) => m.sql).join('\n');

/** The columns each `CREATE TABLE` actually leaves behind, plus any `ADD COLUMN`. */
function columnsFromJournal(): Map<string, Set<string>> {
  const tables = new Map<string, Set<string>>();
  for (const [, table, body] of journalSql.matchAll(
    /CREATE TABLE (?:IF NOT EXISTS )?([a-z_][a-z0-9_]*)\s*\(([\s\S]*?)\n\s*\);/gi,
  )) {
    if (!table || !body) continue;
    const cols = new Set<string>();
    for (const raw of body.split('\n')) {
      const line = raw.trim();
      // Table constraints are not columns, and neither is a comment.
      if (!line || line.startsWith('--') || /^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT)\b/i.test(line))
        continue;
      const name = /^([a-z_][a-z0-9_]*)\b/i.exec(line)?.[1];
      if (name) cols.add(name);
    }
    tables.set(table, cols);
  }
  for (const [, table, col] of journalSql.matchAll(
    /ALTER TABLE ([a-z_][a-z0-9_]*)\s+ADD COLUMN\s+([a-z_][a-z0-9_]*)/gi,
  )) {
    if (table && col) tables.get(table)?.add(col);
  }
  return tables;
}

describe('the registry agrees with the migration journal', () => {
  const journal = columnsFromJournal();

  it('parsed the journal at all', () => {
    // A comparison that silently parsed nothing would pass everything under it.
    expect(journal.size).toBe(7);
    expect(journal.get('start_dialoger')?.size).toBe(8);
  });

  for (const [name, entity] of Object.entries(startEntities)) {
    it(`${name} → ${entity.table}: the declared fields ARE the table's columns`, () => {
      const actual = journal.get(entity.table);
      expect(actual, `no CREATE TABLE for '${entity.table}'`).toBeDefined();
      expect(Object.keys(entity.fields.shape).sort()).toEqual([...(actual ?? [])].sort());
    });
  }

  it('leaves the counters out: tables keyed by an hour, a day or a hash, not entities', () => {
    const declared = Object.values(startEntities).map((e) => e.table);
    for (const table of ['start_timkvot', 'start_dygnskostnad', 'start_besokarkvot', 'start_dygnssalt']) {
      expect(journal.has(table)).toBe(true);
      expect(declared).not.toContain(table);
    }
  });
});

describe('the declared model', () => {
  it('emits every declared entity, deterministically', () => {
    expect(Object.keys(startModel.entities)).toEqual(['dialog', 'tur', 'utkast']);
  });

  it("declares everything a visitor writes erasable, so no event can carry it", () => {
    expect(startEntities.utkast.erasable).toEqual(['titel', 'arbetssatt', 'roller', 'regler', 'kopplingar', 'nasta_ar', 'skiss']);
    expect(startEntities.tur.erasable).toEqual(['text']);
  });

  it('marks the assistant key and the expiry key as held by a system principal only', () => {
    const held = Object.fromEntries(startManifest.permissions.map((p) => [p.key, p.holder ?? null]));
    expect(held['dialog:assistera']).toBe('system');
    expect(held['start:rensa']).toBe('system');
    expect(held['dialog:svara']).toBeNull();
  });

  it('schedules the expiry pass and the purge a day after it', () => {
    expect(startManifest.schedules?.map((s) => s.operation).sort()).toEqual(['start/radera-dialog', 'start/utga']);
  });
});
