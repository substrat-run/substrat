/**
 * Track B (scope-facets.md §7): what a script answers once `SCOPE` binds the supervisor class and nothing
 * binds `SCOPE_SUPERVISED`, over the fixture's two classes, and the read the platform makes before it.
 */
import { runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { facetMoveState, scopeId, switchHolds } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SWITCH_HOLDS_NAME } from '../src/host.js';
import { e, existingScope, facetOnly, invoke, objectOnly, routed } from './move-fixture.js';

describe('a script whose SCOPE is the supervisor class', () => {
  it('says a facet serves the scope, and that no move is registered', async () => {
    const { t, s } = await existingScope();
    await routed.moveScopeIntoFacetLocal(s);
    await invoke(facetOnly, t, s, 'facets/touch', { noteId: 'written' });
    for (const opts of [{}, { wakeRoute: true }]) {
      expect(facetMoveState.parse(await facetOnly.facetMoveStateLocal(s, opts))).toEqual({ class: 'supervised', registration: null });
    }
    // Before the switch the object form still says where the scope stands.
    expect(await routed.facetMoveStateLocal(s)).toMatchObject({ class: 'supervised', registration: null });
  });

  it('refuses the read on an object that holds rows of its own, as every call on it', async () => {
    const s = scopeId.parse(ulid());
    const supervisor = e.SCOPE.get(e.SCOPE.idFromName(s));
    await runInDurableObject(supervisor, (_i, state) => {
      state.storage.sql.exec('DROP TABLE IF EXISTS _substrat_supervisor');
      state.storage.sql.exec('CREATE TABLE _substrat_outbox (id TEXT PRIMARY KEY)');
      state.storage.sql.exec(`INSERT INTO _substrat_outbox (id) VALUES ('x')`);
    });
    await runInDurableObject(supervisor, (_i, state) => state.abort('end-form test: fenced from now on')).catch(() => undefined);
    await expect(facetOnly.facetMoveStateLocal(s)).rejects.toThrow(/ScopeFacetFenced/);
  });
});

describe('the rewind holds', () => {
  it('are read whole from the object form, before the class behind SCOPE changes', async () => {
    const scope = scopeId.parse(ulid());
    const holds = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(SWITCH_HOLDS_NAME)) as unknown as {
      switchHoldToken(): Promise<number>;
      switchHoldClaim(scopeId: string, moduleIds: string[], claimId: string, token: number): Promise<void>;
    };
    expect(await objectOnly.switchHoldsLocal()).toEqual([]);
    await holds.switchHoldClaim(scope, ['facets', 'vertical:sibling'], ulid(), await holds.switchHoldToken());
    const read = switchHolds.parse({ holds: await objectOnly.switchHoldsLocal() });
    expect(read.holds.sort((a, b) => a.moduleId.localeCompare(b.moduleId))).toEqual([
      { scopeId: scope, moduleId: 'facets' },
      { scopeId: scope, moduleId: 'vertical:sibling' },
    ]);
    // The host of an app that runs both classes reads the same object.
    expect(await routed.switchHoldsLocal()).toHaveLength(2);
  });
});
