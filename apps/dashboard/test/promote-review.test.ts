import { notMovedIn, notMovedSentence } from '../src/not-moved.js';
import { ApiError as TeamApiError } from '../web/src/lib/api.generated.js';
import { describe, expect, it } from 'vitest';
import { FACET_SCOPES_NEED_CLASS_REASON, OBJECT_BROKERS_LEFT_REASON, OBJECT_SCOPES_LEFT_REASON, facetScopesWithoutClassRefusal, objectBrokersLeftRefusal, objectScopesLeftRefusal, type MigrationDiff } from '@substrat-run/contracts';
import { diffRegistries, grantShapeHolderNotes, hasRegistryChange, registryDirection, type RegistryLike } from '../web/src/lib/registry-diff.js';
import {
  classifyRefusal,
  honour,
  migrationScopeTypeLabel,
  planMigration,
  planPermission,
  promotedToast,
  promoteFailureToast,
  promoteWithCheckpoint,
  outstanding,
  readyToPromote,
  type Acks,
  type Checkpoint,
  type PromoteReviewWire,
} from '../web/src/lib/promote-review.js';

/**
 * The promote dialog's decisions (#1677). The dashboard has no DOM test setup, so the two
 * claims worth making about it live in plain functions:
 *
 *   1. what the person is shown is a true diff of the two registries, said plainly; and
 *   2. an acknowledgement is only ever sent for a change that was shown, and ticked on its own.
 *
 * The second is the security-relevant one, so the flow tests run against a GATE that behaves
 * like the registry's (`promoteVersion`): it refuses a promote whose permission digest, then
 * whose migration digest, differs until that kind is acknowledged — and it records what it
 * was sent. "The gate was never sent the flag" is then something an assertion can say.
 */

const reg = (over: Partial<RegistryLike> = {}): RegistryLike => ({
  permissions: [
    { key: 'desk:read', description: 'Read tickets' },
    { key: 'desk:write', description: 'Write tickets' },
  ],
  roles: [
    { key: 'agent', permissions: ['desk:read', 'desk:write'] },
    { key: 'viewer', permissions: ['desk:read'] },
  ],
  entityGrants: [{ entityType: 'ticket', permissions: ['desk:read'] }],
  ...over,
});

const review = (over: Partial<PromoteReviewWire> = {}): PromoteReviewWire => ({
  serving: { versionId: 'v1' },
  incoming: { versionId: 'v2' },
  servingRegistry: reg(),
  incomingRegistry: reg(),
  // A new-CLI version whose SQL adds nothing: the "no change" baseline. `null` is not that.
  migrations: { baseline: 'version', added: [], changed: [], total: 0, truncated: false },
  ...over,
});

// The refusal texts the two adapters throw, verbatim.
const PERM_REFUSAL = 'promotion changes the permission surface (aaa111 → bbb222) — acknowledge it explicitly to promote';
const MIG_REFUSAL = 'promotion changes migrations (ccc333 → ddd444) — acknowledge it explicitly to promote';

describe('diffRegistries', () => {
  it('is empty for equal registries, and order is not a change', () => {
    const a = reg();
    const b = reg({
      permissions: [...a.permissions].reverse(),
      roles: [{ key: 'viewer', permissions: ['desk:read'] }, { key: 'agent', permissions: ['desk:write', 'desk:read'] }],
    });
    const d = diffRegistries(a, b);
    expect(hasRegistryChange(d)).toBe(false);
    expect(registryDirection(d)).toBe('none');
  });

  it('reads new keys, widened roles and new grant shapes as additions', () => {
    const d = diffRegistries(
      reg(),
      reg({
        permissions: [...reg().permissions, { key: 'desk:admin', description: 'Administer' }],
        roles: [
          { key: 'agent', permissions: ['desk:read', 'desk:write', 'desk:admin'] },
          { key: 'viewer', permissions: ['desk:read'] },
        ],
        entityGrants: [
          { entityType: 'ticket', permissions: ['desk:read', 'desk:write'] },
          { entityType: 'queue', permissions: ['desk:read'] },
        ],
      }),
    );
    expect(d.addedKeys).toEqual(['desk:admin']);
    expect(d.roleChanges).toEqual([{ key: 'agent', added: ['desk:admin'], removed: [], isNew: false, isGone: false }]);
    expect(d.grantChanges).toEqual([
      { entityType: 'ticket', added: ['desk:write'], removed: [], retired: [], kept: [], isNew: false, isGone: false },
      { entityType: 'queue', added: ['desk:read'], removed: [], retired: [], kept: [], isNew: true, isGone: false },
    ]);
    expect(registryDirection(d)).toBe('adds');
  });

  it('reads removed keys, narrowed roles and gone grant shapes as removals', () => {
    const d = diffRegistries(
      reg(),
      reg({
        permissions: [{ key: 'desk:read', description: 'Read tickets' }],
        roles: [{ key: 'agent', permissions: ['desk:read'] }],
        entityGrants: [],
      }),
    );
    expect(d.removedKeys).toEqual(['desk:write']);
    expect(d.roleChanges.map((r) => [r.key, r.removed, r.isGone])).toEqual([
      ['agent', ['desk:write'], false],
      ['viewer', ['desk:read'], true],
    ]);
    expect(d.grantChanges).toEqual([
      { entityType: 'ticket', added: [], removed: ['desk:read'], retired: [], kept: [], isNew: false, isGone: true },
    ]);
    expect(registryDirection(d)).toBe('removes');
  });

  it('never rounds a mixed change to a side', () => {
    // gains one key and loses another in ONE role
    const both = diffRegistries(
      reg({ roles: [{ key: 'agent', permissions: ['desk:read'] }] }),
      reg({ roles: [{ key: 'agent', permissions: ['desk:write'] }] }),
    );
    expect(registryDirection(both)).toBe('mixed');
    // a re-worded description beside an addition is not "only adds"
    const reworded = diffRegistries(
      reg(),
      reg({
        permissions: [
          { key: 'desk:read', description: 'Read every ticket' },
          { key: 'desk:write', description: 'Write tickets' },
          { key: 'desk:admin', description: 'Administer' },
        ],
      }),
    );
    expect(reworded.changedKeys).toEqual(['desk:read']);
    expect(registryDirection(reworded)).toBe('mixed');
    // a re-worded description alone is a change, and points nowhere
    const only = diffRegistries(reg(), reg({ permissions: [{ key: 'desk:read', description: 'x' }, { key: 'desk:write', description: 'Write tickets' }] }));
    expect(hasRegistryChange(only)).toBe(true);
    expect(registryDirection(only)).toBe('mixed');
  });
});

/**
 * #2082: a key dropped from a grant shape is KEPT by everyone who already holds the shape unless
 * the version also declares it `retired`. The diff says which, so the person promoting sees who
 * loses what before it ships.
 */
describe('diffRegistries: a shape key retired or kept (#2082)', () => {
  const shaped = (permissions: string[], retired?: string[]) =>
    reg({ entityGrants: [{ entityType: 'ticket', permissions, bootstrap: true, ...(retired ? { retired } : {}) }] });

  it('a key dropped without `retired` is kept by existing holders, and the diff says so', () => {
    const d = diffRegistries(shaped(['desk:read', 'desk:write']), shaped(['desk:read']));
    expect(d.grantChanges).toEqual([
      { entityType: 'ticket', added: [], removed: ['desk:write'], retired: [], kept: ['desk:write'], isNew: false, isGone: false },
    ]);
    expect(grantShapeHolderNotes(d.grantChanges[0]!)).toEqual(['existing holders keep desk:write: dropped from the shape but not retired']);
  });

  it('a key dropped and retired is taken from existing holders, a direct grant of it on the entity included', () => {
    const d = diffRegistries(shaped(['desk:read', 'desk:write']), shaped(['desk:read'], ['desk:write']));
    expect(d.grantChanges).toEqual([
      { entityType: 'ticket', added: [], removed: ['desk:write'], retired: ['desk:write'], kept: [], isNew: false, isGone: false },
    ]);
    expect(grantShapeHolderNotes(d.grantChanges[0]!)).toEqual([
      'existing holders lose desk:write, including any direct grant of desk:write on the same entity',
    ]);
    expect(registryDirection(d)).toBe('removes');
  });

  it('a retirement declared a release AFTER the drop is still a change, and a removal', () => {
    const d = diffRegistries(shaped(['desk:read']), shaped(['desk:read'], ['desk:write']));
    expect(hasRegistryChange(d)).toBe(true);
    expect(d.grantChanges.map((g) => [g.removed, g.retired, g.kept])).toEqual([[[], ['desk:write'], []]]);
    expect(registryDirection(d)).toBe('removes');
  });

  it('a key dropped from a SHARING shape names no holders: it has none to keep or lose it', () => {
    const d = diffRegistries(reg({ entityGrants: [{ entityType: 'ticket', permissions: ['desk:read', 'desk:write'] }] }), reg());
    expect(d.grantChanges.map((g) => [g.removed, g.kept])).toEqual([[['desk:write'], []]]);
    expect(grantShapeHolderNotes(d.grantChanges[0]!)).toEqual([]);
  });

  it('a retirement carried unchanged into the next version is not a change again', () => {
    expect(hasRegistryChange(diffRegistries(shaped(['desk:read'], ['desk:write']), shaped(['desk:read'], ['desk:write'])))).toBe(false);
  });
});

describe('planPermission', () => {
  it('asks nothing of a first promotion, which the gate does not gate either', () => {
    expect(planPermission(review({ serving: null, servingRegistry: null, incomingRegistry: null }))).toBeNull();
  });

  it('asks nothing when the two registries are equal', () => {
    expect(planPermission(review())).toBeNull();
  });

  it('shows the diff when they differ', () => {
    const p = planPermission(review({ incomingRegistry: reg({ permissions: [...reg().permissions, { key: 'desk:admin', description: 'Administer' }] }) }));
    expect(p).toMatchObject({ kind: 'diff', diff: { addedKeys: ['desk:admin'] } });
  });

  // A version pushed before D-39 has `registry: null`. "Nothing to compare" is not "no change".
  it.each([
    ['serving', { servingRegistry: null }, 'serving-has-no-registry'],
    ['incoming', { incomingRegistry: null }, 'incoming-has-no-registry'],
    ['both', { servingRegistry: null, incomingRegistry: null }, 'neither-has-a-registry'],
  ] as const)('a registry missing on the %s side cannot be diffed, and is not read as no change', (_side, over, why) => {
    expect(planPermission(review(over))).toEqual({ kind: 'unverifiable', why });
  });
});

describe('classifyRefusal', () => {
  it('reads both gate messages, with their digest pairs', () => {
    expect(classifyRefusal(PERM_REFUSAL)).toEqual({ kind: 'permission', digests: 'aaa111 → bbb222' });
    expect(classifyRefusal(MIG_REFUSAL)).toEqual({ kind: 'migration', digests: 'ccc333 → ddd444' });
  });
  it('reads any other failure as not a refusal', () => {
    expect(classifyRefusal('version v2 is pending, not admitted — it cannot be promoted')).toBeNull();
    expect(classifyRefusal('control plane unreachable: boom')).toBeNull();
  });
  it('does not guess at a refusal for something it has no section for', () => {
    expect(classifyRefusal('promotion changes the egress policy (a → b) — acknowledge it explicitly to promote')).toBe('unrecognised');
  });
});

describe('honour', () => {
  const shown = (over: Partial<Checkpoint>): Checkpoint => ({ permission: null, migration: null, acknowledged: {}, ...over });
  const diffSection = { kind: 'unverifiable', why: 'neither-has-a-registry' } as const;

  it('counts a kind only when it was shown AND ticked', () => {
    expect(honour(shown({ permission: diffSection }), { permissionChange: true })).toEqual({ permissionChange: true });
    expect(honour(shown({ permission: diffSection }), {})).toEqual({});
  });
  it('drops a flag for a change that was not shown', () => {
    expect(honour(shown({ permission: diffSection }), { permissionChange: true, migrationChange: true })).toEqual({ permissionChange: true });
    expect(honour(shown({}), { permissionChange: true, migrationChange: true })).toEqual({});
  });
  it('keeps what an earlier round acknowledged', () => {
    expect(honour(shown({ migration: { digests: null, sql: null, enforced: false }, acknowledged: { permissionChange: true } }), { migrationChange: true })).toEqual({
      permissionChange: true,
      migrationChange: true,
    });
  });
});

/** A registry gate: refuses per digest, in the order the real one does, and remembers what it was sent. */
function gate(differs: { permission?: boolean; migration?: boolean }) {
  const sent: Array<Acks | undefined> = [];
  return {
    sent,
    promote: async (ack: Acks | undefined) => {
      sent.push(ack);
      if (differs.permission && !ack?.permissionChange) throw new Error(PERM_REFUSAL);
      if (differs.migration && !ack?.migrationChange) throw new Error(MIG_REFUSAL);
    },
  };
}

/** A dialog that records each checkpoint it was shown and answers from a script. */
function dialog(...answers: Array<Acks | null>) {
  const shown: Checkpoint[] = [];
  return {
    shown,
    ask: async (c: Checkpoint) => {
      shown.push(c);
      return answers[shown.length - 1] ?? null;
    },
  };
}

const widened = review({
  incomingRegistry: reg({ permissions: [...reg().permissions, { key: 'desk:admin', description: 'Administer' }] }),
});

describe('promoteWithCheckpoint', () => {
  it('no change: no dialog, and the promote is the request it always was', async () => {
    const g = gate({});
    const d = dialog();
    expect(await promoteWithCheckpoint({ review: async () => review(), promote: g.promote, ask: d.ask })).toBe('promoted');
    expect(d.shown).toEqual([]);
    expect(g.sent).toEqual([undefined]); // no `acknowledge` at all
  });

  it('a first promotion: no dialog, no review-driven ack', async () => {
    const g = gate({});
    const d = dialog();
    const first = review({ serving: null, servingRegistry: null, incomingRegistry: null });
    expect(await promoteWithCheckpoint({ review: async () => first, promote: g.promote, ask: d.ask })).toBe('promoted');
    expect(d.shown).toEqual([]);
    expect(g.sent).toEqual([undefined]);
  });

  it('a permission-only change shows the diff and sends only permissionChange', async () => {
    const g = gate({ permission: true });
    const d = dialog({ permissionChange: true });
    expect(await promoteWithCheckpoint({ review: async () => widened, promote: g.promote, ask: d.ask })).toBe('promoted');
    expect(d.shown).toHaveLength(1);
    expect(d.shown[0]!.permission).toMatchObject({ kind: 'diff' });
    expect(d.shown[0]!.migration).toBeNull();
    expect(g.sent).toEqual([{ permissionChange: true }]);
    expect(g.sent[0]).not.toHaveProperty('migrationChange');
  });

  it('cancelling at the dialog promotes nothing', async () => {
    const g = gate({ permission: true });
    const d = dialog(null);
    expect(await promoteWithCheckpoint({ review: async () => widened, promote: g.promote, ask: d.ask })).toBe('cancelled');
    expect(g.sent).toEqual([]);
  });

  it('an untouched dialog is not an acknowledgement', async () => {
    const g = gate({ permission: true });
    const d = dialog({}); // confirmed with nothing ticked
    expect(await promoteWithCheckpoint({ review: async () => widened, promote: g.promote, ask: d.ask })).toBe('cancelled');
    expect(g.sent).toEqual([]);
  });

  // ---- the security points --------------------------------------------------------------

  describe('never sends an acknowledgement for a change it did not show', () => {
    it('an answer carrying both flags acknowledges only the shown kind', async () => {
      const g = gate({ permission: true });
      const d = dialog({ permissionChange: true, migrationChange: true });
      await promoteWithCheckpoint({ review: async () => widened, promote: g.promote, ask: d.ask });
      expect(g.sent).toEqual([{ permissionChange: true }]);
    });

    it('a flag for an unshown change never reaches the gate even when nothing was shown', async () => {
      // The gate wants nothing; the dialog is never asked; a stray answer could not be applied.
      const g = gate({});
      const d = dialog({ permissionChange: true, migrationChange: true });
      await promoteWithCheckpoint({ review: async () => review(), promote: g.promote, ask: d.ask });
      expect(g.sent).toEqual([undefined]);
    });

    it('a migration refusal after a permission ack is a new question: the permission tick does not cover it', async () => {
      const g = gate({ permission: true, migration: true });
      // Round 1 ticks permission. Round 2 (the migration refusal) answers WITHOUT the migration tick.
      const d = dialog({ permissionChange: true }, { permissionChange: true });
      expect(await promoteWithCheckpoint({ review: async () => widened, promote: g.promote, ask: d.ask })).toBe('cancelled');
      expect(g.sent.every((a) => a?.migrationChange !== true)).toBe(true);
      expect(g.sent).toEqual([{ permissionChange: true }]); // the second promote was never made
    });

    it('acknowledging each kind on its own sends each flag exactly once it has been ticked', async () => {
      const g = gate({ permission: true, migration: true });
      const d = dialog({ permissionChange: true }, { migrationChange: true });
      expect(await promoteWithCheckpoint({ review: async () => widened, promote: g.promote, ask: d.ask })).toBe('promoted');
      // permission was shown first (from the review), migration second (from the refusal)
      expect(d.shown[0]!.migration).toBeNull();
      expect(d.shown[1]!.migration).not.toBeNull();
      expect(d.shown[1]!.acknowledged).toEqual({ permissionChange: true });
      expect(g.sent).toEqual([{ permissionChange: true }, { permissionChange: true, migrationChange: true }]);
    });

    it('a migration-only change shows no permission section and sends only migrationChange', async () => {
      const g = gate({ migration: true });
      const d = dialog({ migrationChange: true });
      expect(await promoteWithCheckpoint({ review: async () => review(), promote: g.promote, ask: d.ask })).toBe('promoted');
      expect(d.shown).toHaveLength(1);
      expect(d.shown[0]!.permission).toBeNull();
      // The SQL diff is empty (the digest moved on a Durable-Object class), and is shown as such.
      expect(d.shown[0]!.migration).toEqual({ digests: 'ccc333 → ddd444', sql: review().migrations, enforced: true });
      expect(g.sent).toEqual([undefined, { migrationChange: true }]);
      expect(g.sent[1]).not.toHaveProperty('permissionChange');
    });

    it('declining the migration section promotes nothing, whatever was ticked before it', async () => {
      const g = gate({ permission: true, migration: true });
      const d = dialog({ permissionChange: true }, null);
      expect(await promoteWithCheckpoint({ review: async () => widened, promote: g.promote, ask: d.ask })).toBe('cancelled');
      expect(g.sent.some((a) => a?.migrationChange)).toBe(false);
    });
  });

  describe('a review that could not be read blocks the promote', () => {
    it('rejects, asks nothing, and sends nothing', async () => {
      const g = gate({});
      const d = dialog({ permissionChange: true });
      await expect(
        promoteWithCheckpoint({
          review: async () => {
            throw new Error('control plane unreachable: boom');
          },
          promote: g.promote,
          ask: d.ask,
        }),
      ).rejects.toThrow('unreachable');
      expect(g.sent).toEqual([]);
      expect(d.shown).toEqual([]);
    });

    it('does not degrade to "no changes, promote" even when the surface would in fact be unchanged', async () => {
      // The positive twin of the "no change" test above: same gate, same versions — the only
      // difference is that the read failed.
      const g = gate({});
      await expect(
        promoteWithCheckpoint({ review: () => Promise.reject(new Error('502')), promote: g.promote, ask: dialog().ask }),
      ).rejects.toThrow('502');
      expect(g.sent).toEqual([]);
    });
  });

  describe('a version with no stored registry requires an explicit acknowledgement', () => {
    it.each([
      ['serving', { servingRegistry: null }],
      ['incoming', { incomingRegistry: null }],
      ['both', { servingRegistry: null, incomingRegistry: null }],
    ] as const)('%s side null: the dialog says it cannot diff and the promote waits for the tick', async (_side, over) => {
      const g = gate({ permission: true });
      const declined = dialog(null);
      expect(await promoteWithCheckpoint({ review: async () => review(over), promote: g.promote, ask: declined.ask })).toBe('cancelled');
      expect(declined.shown[0]!.permission).toMatchObject({ kind: 'unverifiable' });
      expect(g.sent).toEqual([]);

      const ticked = dialog({ permissionChange: true });
      expect(await promoteWithCheckpoint({ review: async () => review(over), promote: gate({ permission: true }).promote, ask: ticked.ask })).toBe('promoted');
    });
  });

  describe('the gate stays the authority', () => {
    it('digests differ but no diff could be drawn: the same dialog opens, as server-reported', async () => {
      const g = gate({ permission: true });
      const d = dialog({ permissionChange: true });
      // the registries diff equal, so the review asks nothing — and the gate still refuses
      expect(await promoteWithCheckpoint({ review: async () => review(), promote: g.promote, ask: d.ask })).toBe('promoted');
      expect(d.shown[0]!.permission).toEqual({ kind: 'server-reported', digests: 'aaa111 → bbb222' });
      expect(g.sent).toEqual([undefined, { permissionChange: true }]);
    });

    it('a refusal for something it has no section for is rethrown with nothing acknowledged', async () => {
      const d = dialog({ permissionChange: true, migrationChange: true });
      const sent: Array<Acks | undefined> = [];
      await expect(
        promoteWithCheckpoint({
          review: async () => review(),
          promote: async (a) => {
            sent.push(a);
            throw new Error('promotion changes the egress policy (a → b) — acknowledge it explicitly to promote');
          },
          ask: d.ask,
        }),
      ).rejects.toThrow('egress policy');
      expect(d.shown).toEqual([]);
      expect(sent).toEqual([undefined]);
    });

    it('other failures are rethrown untouched', async () => {
      await expect(
        promoteWithCheckpoint({
          review: async () => review(),
          promote: async () => {
            throw new Error('version v2 is pending, not admitted — it cannot be promoted');
          },
          ask: dialog().ask,
        }),
      ).rejects.toThrow('not admitted');
    });

    it('a refusal for a kind that WAS acknowledged is surfaced, not retried', async () => {
      // The digest moved under the person between the dialog and the promote.
      const sent: Array<Acks | undefined> = [];
      const d = dialog({ permissionChange: true });
      await expect(
        promoteWithCheckpoint({
          review: async () => widened,
          promote: async (a) => {
            sent.push(a);
            throw new Error(PERM_REFUSAL);
          },
          ask: d.ask,
        }),
      ).rejects.toThrow('permission surface');
      expect(sent).toEqual([{ permissionChange: true }]);
      expect(d.shown).toHaveLength(1);
    });
  });
});

/**
 * The migrations a promote would run (#1677 part b). The gate refuses a SQL change on its own
 * (#1949), except between versions pushed by a CLI older than 0.38.0, whose digest did not cover
 * SQL; the review is what raises one there, and the dialog asks for it before anything is sent. That acknowledgement is client-side, and these hold it to the same rules as
 * the rest: shown before it can be given, ticked on its own, and never skipped.
 */
describe('the migration section from the review (#1677)', () => {
  const ADD = { moduleId: 'desk', version: '0002-priority', sql: 'ALTER TABLE ticket ADD COLUMN priority TEXT;' };
  const withSql = (over: Partial<MigrationDiff> = {}): PromoteReviewWire =>
    review({ migrations: { baseline: 'version', added: [ADD], changed: [], total: 1, truncated: false, ...over } });

  it('planMigration: shown when the review adds or edits one; null only for an empty diff or nothing to compare', () => {
    expect(planMigration(withSql())).toEqual({ digests: null, sql: withSql().migrations, enforced: false });
    expect(planMigration(withSql({ added: [], total: 0 }))).toBeNull();
    expect(planMigration(review({ serving: null, migrations: null }))).toBeNull();
    expect(planMigration(review({ serving: { versionId: 'v2' }, migrations: null }))).toBeNull();
  });

  it('asks by the gate’s own rule when the review carries it, whatever the diffs can show', () => {
    const classes = { known: true as const, added: ['CounterDO'], removed: [], relisted: false };
    const judged = (permissionChange: boolean, migrationChange: boolean, over: Partial<MigrationDiff> = { added: [], total: 0 }) =>
      ({ ...withSql(over), classes, needs: { permissionChange, migrationChange } });
    // The digest moved on a class alone: an empty SQL diff, and still asked about.
    expect(planMigration(judged(false, true))).toEqual({ digests: null, sql: judged(false, true).migrations, enforced: true, classes });
    expect(planMigration(judged(false, false))).toBeNull();
    // Registries that diff equal under a digest that moved: a change the dialog cannot list.
    expect(planPermission(judged(true, false))).toEqual({ kind: 'server-reported', digests: null });
    expect(planPermission({ ...judged(false, false), servingRegistry: null })).toBeNull();
  });

  it('each migration names the scope types that run it (#3649); an app with one type is labelled nothing', () => {
    const typed = withSql();
    typed.incomingRegistry = {
      ...reg(),
      scopeTypes: [
        { name: 'home', modules: ['desk'], roles: [], stores: [], children: ['case'], accepts: ['direct'] },
        { name: 'case', modules: ['desk', 'notes'], roles: [], stores: [], children: [], accepts: ['parent'] },
      ],
    };
    const section = planMigration(typed)!;
    expect(migrationScopeTypeLabel(section, 'desk')).toBe('scope types: home, case');
    expect(migrationScopeTypeLabel(section, 'notes')).toBe('scope type: case');
    expect(migrationScopeTypeLabel(planMigration(withSql())!, 'desk')).toBeNull();
  });

  it('planMigration: NO SQL carried is "not available" and asked about — never read as no change', () => {
    expect(planMigration(review({ migrations: null }))).toEqual({ digests: null, sql: null, enforced: false });
  });

  it('a version with no SQL, which the gate lets through, still waits for the migration tick', async () => {
    const g = gate({});
    const declined = dialog({});
    expect(await promoteWithCheckpoint({ review: async () => review({ migrations: null }), promote: g.promote, ask: declined.ask })).toBe('cancelled');
    expect(declined.shown[0]!.migration).toEqual({ digests: null, sql: null, enforced: false });
    expect(g.sent).toEqual([]);
    const ticked = dialog({ migrationChange: true });
    expect(await promoteWithCheckpoint({ review: async () => review({ migrations: null }), promote: g.promote, ask: ticked.ask })).toBe('promoted');
    expect(g.sent).toEqual([{ migrationChange: true }]);
  });

  it('a SQL-only change the gate does not see is asked for BEFORE the promote, and sent only if ticked', async () => {
    const g = gate({});
    const d = dialog({ migrationChange: true });
    expect(await promoteWithCheckpoint({ review: async () => withSql(), promote: g.promote, ask: d.ask })).toBe('promoted');
    expect(d.shown).toHaveLength(1);
    expect(d.shown[0]!.migration).toMatchObject({ enforced: false, sql: { added: [ADD] } });
    expect(g.sent).toEqual([{ migrationChange: true }]);
  });

  it('not ticked → nothing is promoted, though the gate would have let it through', async () => {
    const g = gate({});
    expect(await promoteWithCheckpoint({ review: async () => withSql(), promote: g.promote, ask: dialog({}).ask })).toBe('cancelled');
    expect(await promoteWithCheckpoint({ review: async () => withSql(), promote: g.promote, ask: dialog(null).ask })).toBe('cancelled');
    expect(g.sent).toEqual([]);
  });

  it('the permission tick does not cover it', async () => {
    const g = gate({ permission: true });
    const both = { ...withSql(), incomingRegistry: widened.incomingRegistry };
    expect(await promoteWithCheckpoint({ review: async () => both, promote: g.promote, ask: dialog({ permissionChange: true }).ask })).toBe('cancelled');
    expect(g.sent).toEqual([]);
  });

  it('a gate refusal with SQL in the review shows the SQL, now enforced', async () => {
    const g = gate({ migration: true });
    const noSqlChange = withSql({ added: [], total: 0 });
    const d = dialog({ migrationChange: true });
    expect(await promoteWithCheckpoint({ review: async () => noSqlChange, promote: g.promote, ask: d.ask })).toBe('promoted');
    expect(d.shown[0]!.migration).toEqual({ digests: 'ccc333 → ddd444', sql: noSqlChange.migrations, enforced: true });
  });

  it('a gate refusal with NO SQL carried was already asked about, and the tick carries through', async () => {
    const g = gate({ migration: true });
    const d = dialog({ migrationChange: true });
    expect(await promoteWithCheckpoint({ review: async () => review({ migrations: null }), promote: g.promote, ask: d.ask })).toBe('promoted');
    expect(d.shown).toHaveLength(1);
    expect(d.shown[0]!.migration).toEqual({ digests: null, sql: null, enforced: false });
    expect(g.sent).toEqual([{ migrationChange: true }]);
  });
});

describe('the export-break acknowledgement (#1705 PR 3)', () => {
  const listing = { affected: [{ scopeId: 's1', vertical: 'acme/board', type: 'crm.a', schemaVersion: 1, incoming: null }], otherTenants: 2 };
  const BREAK_REFUSAL =
    'promotion drops or re-versions 1 exported event type(s) that 3 installed app(s) in 3 tenant(s) import — their edges would stop delivering it. Acknowledge it explicitly (exportBreak) to promote';
  /** The registry's gate with the export-break refusal, which fires after the digests do. */
  const breakGate = (breaks: boolean) => {
    const sent: Array<Acks | undefined> = [];
    return {
      sent,
      promote: async (ack: Acks | undefined) => {
        sent.push(ack);
        if (breaks && !ack?.exportBreak) throw new Error(BREAK_REFUSAL);
      },
    };
  };

  it('a review that names broken apps asks up front, and sends exportBreak only once ticked', async () => {
    const g = breakGate(true);
    const d = dialog({ exportBreak: true });
    const outcome = await promoteWithCheckpoint({ review: async () => review({ exportBreaks: listing }), promote: g.promote, ask: d.ask });
    expect(outcome).toBe('promoted');
    expect(d.shown[0]?.exportBreak).toEqual({ kind: 'listing', listing });
    expect(g.sent).toEqual([{ exportBreak: true }]);
  });

  it('an unticked box is no acknowledgement: nothing is sent', async () => {
    const g = breakGate(true);
    const d = dialog({});
    // The dialog answered, but without the box; the flow stops rather than promoting.
    expect(await promoteWithCheckpoint({ review: async () => review({ exportBreaks: listing }), promote: g.promote, ask: d.ask })).toBe(
      'cancelled',
    );
    expect(g.sent).toEqual([]);
  });

  it('a refusal the review did not foresee is shown in the gate\'s own counted words, then asked', async () => {
    const g = breakGate(true);
    const d = dialog({ exportBreak: true });
    expect(await promoteWithCheckpoint({ review: async () => review(), promote: g.promote, ask: d.ask })).toBe('promoted');
    expect(d.shown[0]?.exportBreak).toEqual({ kind: 'server-reported', summary: BREAK_REFUSAL });
    expect(g.sent).toEqual([undefined, { exportBreak: true }]);
  });

  it('classifies the export-break refusal, and a flag for a section never shown counts for nothing', () => {
    expect(classifyRefusal(`HTTP 409: ${BREAK_REFUSAL}`)).toEqual({ kind: 'export-break', summary: BREAK_REFUSAL });
    const shownNothing: Checkpoint = { permission: null, migration: null, exportBreak: null, acknowledged: {} };
    expect(honour(shownNothing, { exportBreak: true })).toEqual({});
  });
});

/**
 * All three kinds at once (#1677 × #1705 PR 3): a permission change, migrations the review
 * shows, and an export break. The two features met in one merge, and the property is that
 * none of their clauses was dropped there: nothing promotes until every kind is ticked.
 */
describe('a review that needs all three acknowledgements', () => {
  const listing = { affected: [{ scopeId: 's1', vertical: 'acme/board', type: 'crm.a', schemaVersion: 1, incoming: null }] };
  const allThree = review({
    incomingRegistry: widened.incomingRegistry,
    migrations: { baseline: 'version', added: [{ moduleId: 'desk', version: '0002', sql: 'ALTER TABLE t ADD c TEXT;' }], changed: [], total: 1, truncated: false },
    exportBreaks: listing,
  });
  const EVERY = { permissionChange: true, migrationChange: true, exportBreak: true } as const;

  it('readyToPromote: true only with every outstanding kind ticked — each of the seven partial ticks is not', () => {
    const left = { permission: true, migration: true, exportBreak: true, copyFailed: false, copySkipped: false, noCopy: false };
    const kinds = ['permission', 'migration', 'exportBreak'] as const;
    for (let mask = 0; mask < 8; mask++) {
      const ticked = { permission: !!(mask & 1), migration: !!(mask & 2), exportBreak: !!(mask & 4), copyFailed: false, copySkipped: false, noCopy: false };
      expect(readyToPromote(left, ticked), JSON.stringify(ticked)).toBe(mask === 7);
    }
    // And a kind that is not outstanding needs no tick.
    for (const k of kinds) {
      expect(readyToPromote({ ...left, [k]: false }, { permission: k !== 'permission', migration: k !== 'migration', exportBreak: k !== 'exportBreak', copyFailed: false, copySkipped: false, noCopy: false })).toBe(true);
    }
  });

  it('the flow asks all three in one dialog, and any two of them promote nothing', async () => {
    for (const missing of ['permissionChange', 'migrationChange', 'exportBreak'] as const) {
      const g = gate({ permission: true });
      const { [missing]: _left, ...two } = EVERY;
      const d = dialog(two);
      expect(await promoteWithCheckpoint({ review: async () => allThree, promote: g.promote, ask: d.ask }), missing).toBe('cancelled');
      expect(d.shown[0]).toMatchObject({
        permission: { kind: 'diff' },
        migration: { enforced: false },
        exportBreak: { kind: 'listing', listing },
      });
      expect(g.sent).toEqual([]);
    }
  });

  it('and all three ticked promote once, carrying exactly the three flags', async () => {
    const g = gate({ permission: true });
    const d = dialog(EVERY);
    expect(await promoteWithCheckpoint({ review: async () => allThree, promote: g.promote, ask: d.ask })).toBe('promoted');
    expect(d.shown).toHaveLength(1);
    expect(g.sent).toEqual([EVERY]);
  });
});

describe('a safety copy that failed (K-79)', () => {
  const binding = { base: 'v1', digest: 'a'.repeat(64) };
  const REFUSED = 'nothing was changed: the safety copy of install s1 could not be taken (reference r1). Try again, or release it without a copy';
  /** The real gate's order: the migration acknowledgement first, then the copy. */
  const copyGate = () => {
    const sent: Array<Acks | undefined> = [];
    return {
      sent,
      promote: async (ack: Acks | undefined) => {
        sent.push(ack);
        if (!ack?.migrationChange) throw new Error(MIG_REFUSAL);
        if (!ack.withoutCopy) throw Object.assign(new Error(REFUSED), { body: { reason: 'pre_promote_copy_failed' } });
      },
    };
  };

  it('asks on its own, after the change was acknowledged, and goes on only when ticked', async () => {
    const g = copyGate();
    const d = dialog({ migrationChange: true }, { withoutCopy: true });
    expect(await promoteWithCheckpoint({ review: async () => review({ review: binding }), promote: g.promote, ask: d.ask })).toBe('promoted');
    expect(d.shown.map((c) => c.copyFailed ?? null)).toEqual([null, { summary: REFUSED }]);
    expect(g.sent.slice(1)).toEqual([{ migrationChange: true, review: binding }, { migrationChange: true, withoutCopy: true, review: binding }]);

    for (const answer of [null, {}, { migrationChange: true }] as const) {
      const stopped = copyGate();
      const asked = dialog({ migrationChange: true }, answer);
      expect(await promoteWithCheckpoint({ review: async () => review({ review: binding }), promote: stopped.promote, ask: asked.ask })).toBe('cancelled');
      expect(stopped.sent.some((a) => a?.withoutCopy)).toBe(false);
    }
  });

  it('a tick for a copy never shown as failed counts for nothing, and a first promotion reads its refusal too', async () => {
    expect(honour({ permission: null, migration: null, acknowledged: {} }, { withoutCopy: true })).toEqual({});
    const sent: Array<Acks | undefined> = [];
    const d = dialog({ withoutCopy: true });
    const first = { ...binding, base: null };
    const outcome = await promoteWithCheckpoint({
      review: async () => review({ serving: null, review: first }),
      promote: async (ack) => {
        sent.push(ack);
        if (!ack?.withoutCopy) throw Object.assign(new Error(REFUSED), { body: { reason: 'pre_promote_copy_failed' } });
      },
      ask: d.ask,
    });
    expect(outcome).toBe('promoted');
    expect(sent).toEqual([{ review: first }, { withoutCopy: true, review: first }]);
  });

  it('does not waive a copy when an older worker returns no binding', async () => {
    const g = copyGate();
    const d = dialog({ migrationChange: true }, { withoutCopy: true });
    await expect(promoteWithCheckpoint({ review: async () => review({ review: null }), promote: g.promote, ask: d.ask })).rejects.toThrow(REFUSED);
    expect(g.sent.some((ack) => ack?.withoutCopy)).toBe(false);
  });
});

describe('a safety copy that would be skipped (K-79, amended)', () => {
  const binding = { base: 'v1', digest: 'a'.repeat(64) };
  const SKIPPED = 'nothing was changed: no safety copy can be taken of these installs';
  const skip = (scopeId: string) => ({ scopeId, reason: 'its script serves a copy that holds none of its data' });

  it('sends exactly the installs it showed, and asks again when the list grows', async () => {
    // The gate's skipped installs: s1 at first, then s1 and s2 once the first answer is in.
    const lists = [[skip('s1')], [skip('s1'), skip('s2')]];
    const sent: Array<Acks | undefined> = [];
    const d = dialog({ copySkipped: ['s1', 'tampered'] }, { copySkipped: [] });
    const outcome = await promoteWithCheckpoint({
      review: async () => review({ serving: null, review: { ...binding, base: null } }),
      promote: async (ack) => {
        sent.push(ack);
        const list = lists[Math.min(sent.length - 1, 1)]!;
        if (!list.every((x) => ack?.copySkipped?.includes(x.scopeId))) {
          throw Object.assign(new Error(SKIPPED), { body: { reason: 'pre_promote_copy_skipped', copySkipped: list } });
        }
      },
      ask: d.ask,
    });
    expect(outcome).toBe('promoted');
    expect(d.shown.map((c) => c.copySkipped?.installs.map((x) => x.scopeId))).toEqual([['s1'], ['s1', 's2']]);
    // The box is asked for on each, the second time too, though s1 was acknowledged before.
    expect(d.shown.map((c) => outstanding(c).copySkipped)).toEqual([true, true]);
    expect(sent.map((a) => a?.copySkipped)).toEqual([undefined, ['s1'], ['s1', 's2']]);
  });
});

describe('installs that would get no safety copy at all (K-79, amended)', () => {
  const binding = { base: 'v1', digest: 'a'.repeat(64) };
  const NONE = 'nothing was changed: no safety copy is taken of some installs it migrates';
  const noCopy = (counts: { installs: number; teams: number }) =>
    Object.assign(new Error(NONE), { body: { reason: 'pre_promote_no_copy', noCopy: counts } });

  it('sends exactly the counts it showed, and asks again, unticked, when they changed', async () => {
    const first = { installs: 2, teams: 1 };
    const grown = { installs: 3, teams: 2 };
    const sent: Array<Acks | undefined> = [];
    const d = dialog({ noCopy: { installs: 99, teams: 99 } }, { noCopy: first });
    const outcome = await promoteWithCheckpoint({
      review: async () => review({ serving: null, review: { ...binding, base: null } }),
      promote: async (ack) => {
        sent.push(ack);
        if (sent.length === 1) throw noCopy(first);
        if (ack?.noCopy?.installs !== grown.installs) throw noCopy(grown);
      },
      ask: d.ask,
    });
    expect(outcome).toBe('promoted');
    expect(d.shown.map((c) => c.noCopy)).toEqual([{ counts: first }, { counts: grown, changed: true }]);
    expect(d.shown.map((c) => outstanding(c).noCopy)).toEqual([true, true]);
    expect(sent.map((a) => a?.noCopy)).toEqual([undefined, first, grown]);
  });

  it('is never accepted by the box for a copy that failed', async () => {
    const sent: Array<Acks | undefined> = [];
    const d = dialog({ withoutCopy: true }, { withoutCopy: true });
    const outcome = await promoteWithCheckpoint({
      review: async () => review({ review: binding }),
      promote: async (ack) => {
        sent.push(ack);
        if (!ack?.withoutCopy) throw Object.assign(new Error('the copy failed'), { body: { reason: 'pre_promote_copy_failed' } });
        if (!ack.noCopy) throw noCopy({ installs: 4, teams: 3 });
      },
      ask: d.ask,
    });
    expect(outcome).toBe('cancelled');
    expect(sent.some((a) => a?.noCopy)).toBe(false);
  });
});

describe('the review binding (#2333)', () => {
  const B1 = { base: 'v1', digest: 'a'.repeat(64) };
  const B2 = { base: 'v9', digest: 'b'.repeat(64) };
  /** An error the way `call` raises a review refusal: the problem's reason beside its sentence. */
  const moved = () => Object.assign(new Error('the promote review is stale: …'), { reason: 'promote_review_stale' });

  it('reads the reason, never the sentence', () => {
    expect(classifyRefusal('anything at all', 'promote_review_stale')).toEqual({ kind: 'review-moved' });
    expect(classifyRefusal('anything at all', 'promote_review_unbound')).toEqual({ kind: 'review-moved' });
    expect(classifyRefusal('the promote review is stale: it was read against version v1')).toBeNull();
    expect(classifyRefusal(PERM_REFUSAL, 'some_other_reason')).toEqual({ kind: 'permission', digests: 'aaa111 → bbb222' });
  });

  it('sends the binding with every promote, even one that acknowledges nothing', async () => {
    const sent: unknown[] = [];
    await promoteWithCheckpoint({ review: async () => review({ review: B1 }), promote: async (a) => void sent.push(a), ask: async () => null });
    expect(sent).toEqual([{ review: B1 }]);
  });

  it('a stale refusal reads the review again and asks it from scratch, with the new binding', async () => {
    const reads = [review({ review: B1, incomingRegistry: reg({ permissions: [] }) }), review({ serving: { versionId: 'v9' }, review: B2, incomingRegistry: reg({ permissions: [] }) })];
    const sent: unknown[] = [];
    const shown: Checkpoint[] = [];
    const outcome = await promoteWithCheckpoint({
      review: async () => reads.shift()!,
      promote: async (a) => {
        sent.push(a);
        if (sent.length === 1) throw moved();
      },
      ask: async (c) => (shown.push(c), { permissionChange: true }),
    });
    expect(outcome).toBe('promoted');
    expect(shown.map((c) => c.reviewMoved ?? false)).toEqual([false, true]);
    expect(shown[1]!.acknowledged).toEqual({});
    expect(sent).toEqual([{ permissionChange: true, review: B1 }, { permissionChange: true, review: B2 }]);
  });

  it('a stale refusal from the team client carries its reason in the problem body, and is read from there', async () => {
    // The generated client's `ApiError` keeps the parsed problem body, not a `reason` field.
    const fromClient = () => new TeamApiError(412, 'the promote review is stale: …', { reason: 'promote_review_stale' });
    const reads = [review({ review: B1, incomingRegistry: reg({ permissions: [] }) }), review({ serving: { versionId: 'v9' }, review: B2, incomingRegistry: reg({ permissions: [] }) })];
    const sent: unknown[] = [];
    const shown: Checkpoint[] = [];
    const outcome = await promoteWithCheckpoint({
      review: async () => reads.shift()!,
      promote: async (a) => {
        sent.push(a);
        if (sent.length === 1) throw fromClient();
      },
      ask: async (c) => (shown.push(c), { permissionChange: true }),
    });
    expect(outcome).toBe('promoted');
    expect(shown.map((c) => c.reviewMoved ?? false)).toEqual([false, true]);
    expect(sent).toEqual([{ permissionChange: true, review: B1 }, { permissionChange: true, review: B2 }]);
  });

  it('a first promotion met by a digest refusal reads the review again: something serves now', async () => {
    const reads = [review({ serving: null, review: null }), review({ review: B1, incomingRegistry: reg({ permissions: [] }) })];
    const sent: unknown[] = [];
    const outcome = await promoteWithCheckpoint({
      review: async () => reads.shift()!,
      promote: async (a) => {
        sent.push(a);
        if (sent.length === 1) throw new Error(PERM_REFUSAL);
      },
      ask: async () => ({ permissionChange: true }),
    });
    expect(outcome).toBe('promoted');
    expect(sent).toEqual([undefined, { permissionChange: true, review: B1 }]);
  });

  it('prod moving under every review is reported, not chased', async () => {
    let promotes = 0;
    const run = promoteWithCheckpoint({
      review: async () => review({ review: B1 }),
      promote: async () => {
        promotes++;
        throw moved();
      },
      ask: async () => ({}),
    });
    await expect(run).rejects.toThrow(/kept changing/);
    expect(promotes).toBe(3);
  });
});

describe('the toast after a promote (K-79)', () => {
  it('names each install it took no safety copy of, why, and that the migration runs on it without a copy', () => {
    expect(promotedToast('acme/helpdesk', 'prod')).toEqual({
      status: 'success', title: 'Promoted to prod', detail: 'acme/helpdesk now serves prod from this version.',
    });
    const toast = promotedToast('acme/helpdesk', 'prod', [{ scopeId: 's2', reason: 'its script serves a copy that holds none of its data' }]);
    expect(toast.status).toBe('warning');
    expect(toast.title).toBe('Promoted to prod, without a copy of 1 install');
    expect(toast.detail).toContain(
      'Install s2 was not copied before the release: its script serves a copy that holds none of its data. The migration runs on it without a copy.',
    );
    const both = { scopeId: 's5', reason: 'a mark' };
    const overlap = promotedToast('acme/helpdesk', 'prod', [both], [both]);
    expect(overlap.detail).toContain('Install s5 was not copied before the release: a mark. It was not moved onto the new version either, so the migration has not run on it.');
    expect(overlap.detail).not.toContain('runs on it without a copy');
    const moved = promotedToast('acme/helpdesk', 'prod', [], [{ scopeId: 's3', reason: 'the copy its script serves holds only a mark; its data is not lost' }]);
    expect(moved.status).toBe('warning');
    expect(moved.title).toBe('Promoted to prod, 1 install not moved');
    expect(moved.detail).toContain(
      'Install s3 was not moved onto the new version: the copy its script serves holds only a mark; its data is not lost. The installs that could move did. ' +
        'It keeps running on the version it had. Platform staff see it on an ops row.',
    );
  });
});

describe('installs a promote did not copy because they are suspended or archived (K-79)', () => {
  it('are counted in the toast, other teams\' as one number', () => {
    const toast = promotedToast('acme/helpdesk', 'prod', [], [], { suspended: 1, archived: 0, otherTeams: 2 });
    expect(toast.status).toBe('success');
    expect(toast.detail).toContain(
      '3 installs are suspended or archived and were not copied by this release (1 suspended, 2 in other teams). Each is copied before it is made active again. ' +
        'If the app is built with @substrat-run/adapter-cloudflare older than 0.308.0, it may be migrated before that, without a copy.',
    );
  });
});

describe('what a promote warns of', () => {
  it('is a warning in the toast, in the control plane\'s words', () => {
    expect(promotedToast('acme/helpdesk', 'prod', [], [], undefined, ['Sign-in moved.'])).toEqual({
      status: 'warning', title: 'Promoted to prod, with a warning', detail: 'acme/helpdesk now serves prod from this version. Sign-in moved.',
    });
  });
});

describe('installs a refused promote left behind', () => {
  it('are read off the 409\'s body, in the sentence the toast uses', () => {
    const left = { scopeId: 's6', reason: 'a mark' };
    expect(notMovedIn(JSON.stringify({ detail: 'x', installsNotMoved: [left, { scopeId: 1 }] }))).toEqual([left]);
    expect(notMovedIn('not json')).toEqual([]);
    expect(promotedToast('acme/helpdesk', 'prod', [], [left]).detail).toContain(notMovedSentence(left));
    // One whose move stopped is served as it was: nothing of it was emptied, and nobody has to repair it.
    const busy = { scopeId: 's2', reason: 'it was written to, so it is served as it was; promote this version again', intact: true };
    expect(notMovedIn({ installsNotMoved: [busy] })).toEqual([busy]);
    expect(promotedToast('acme/helpdesk', 'prod', [], [busy]).detail).toContain(
      `Install s2 was not moved onto the new version: ${busy.reason}. The installs that could move did.`);
    expect(notMovedSentence(busy)).not.toMatch(/emptied|staff/);
  });

  it('one a later promote reached first is said with its reason alone, never as an emptied copy', () => {
    const overtaken = { scopeId: 's7', reason: 'the app was promoted again', overtaken: true };
    expect(notMovedIn({ installsNotMoved: [overtaken] })).toEqual([overtaken]);
    expect(notMovedSentence(overtaken)).toBe('Install s7 was not moved onto this version: the app was promoted again.');
    expect(promotedToast('acme/helpdesk', 'prod', [overtaken], [overtaken]).detail).not.toContain('has not run on it');
  });
});

describe('a promote refused while installs live in facets (Track B)', () => {
  it('is titled as that refusal, with the plane\'s sentence as it is; any other failure keeps its title', () => {
    const said = facetScopesWithoutClassRefusal({ inFacets: 1, unread: 0 })!;
    expect(promoteFailureToast(new TeamApiError(409, said, { reason: FACET_SCOPES_NEED_CLASS_REASON }))).toEqual({
      title: 'Not promoted: installs live in facets',
      detail: said,
    });
    const left = objectScopesLeftRefusal({ installs: 2, copies: 0, unread: 0 })!;
    expect(promoteFailureToast(new TeamApiError(409, left, { reason: OBJECT_SCOPES_LEFT_REASON }))).toEqual({
      title: 'Not promoted: installs are still in the object form',
      detail: left,
    });
    const brokers = objectBrokersLeftRefusal({ version: 'host', left: 1, unread: 0, unplaced: 0 })!;
    expect(promoteFailureToast(new TeamApiError(409, brokers, { reason: OBJECT_BROKERS_LEFT_REASON }))).toEqual({
      title: 'Not promoted: delivery brokers are still in the object form',
      detail: brokers,
    });
    expect(promoteFailureToast(new TeamApiError(409, 'version v2 is pending, not admitted', {}))).toEqual({
      title: 'Promotion failed',
      detail: 'version v2 is pending, not admitted',
    });
  });
});
