import { describe, expect, it } from 'vitest';
import { SIGN_IN_RECORDS_MOVE_ID, ulid } from '@substrat-run/kernel';
import { environmentScriptDeleteRefusal } from '../src/environment-script-delete.js';
import { environmentServingRefFor, majorServingRefFor, stableDeploymentRefFor, deploymentRefFor } from '../src/deploy.js';

/**
 * D-83 (#3530): the one guard in front of deleting a named environment's own script, which takes its
 * Durable Object storage with it. Each row is one thing that must keep the script.
 */
describe('environmentScriptDeleteRefusal', () => {
  const slug = 't-acme/desk';
  const ref = environmentServingRefFor(slug, ulid());
  const other = ulid();
  const clear = { slug, name: 'staging', ref, storageStranded: false, scopes: [], copies: [], movedFrom: new Map<string, string>() };

  it('lets an environment script with nothing left on it go', () => {
    expect(environmentScriptDeleteRefusal(clear)).toBeNull();
  });

  it.each([
    ["production's stable script", { ref: stableDeploymentRefFor(slug) }, 'not a script an environment'],
    ["a major's script", { ref: majorServingRefFor(slug, 2) }, 'not a script an environment'],
    ["a version's archive script", { ref: deploymentRefFor(slug, ulid()) }, 'not a script an environment'],
    ["another app's environment script", { ref: environmentServingRefFor('t-acme/crm', ulid()) }, 'not a script an environment'],
    ['storage left stranded by the reap', { storageStranded: true }, 'stranded'],
    ['an archived scope still on it', { scopes: [{ id: other, status: 'archived', servingRef: ref }] }, `scope ${other} (archived)`],
    ['a kept copy on it', { copies: [{ scopeId: other, scriptRef: ref, state: 'kept' }] }, `kept copy of the scope ${other}`],
    ['a living scope that was moved from it', {
      scopes: [{ id: other, tenantId: 't1', status: 'archived', servingRef: null }],
      copies: [{ tenantId: 't1', scopeId: other, scriptRef: ref, state: 'done' }],
    }, `the scope ${other} (archived) was moved from it`],
    ['a scope of another app that was moved from it', { movedFrom: new Map([[ref, `the scope ${other} (active) was moved from it`]]) }, `the scope ${other} (active) was moved from it`],
  ] as const)('keeps it for %s', (_what, change, reason) => {
    expect(environmentScriptDeleteRefusal({ ...clear, ...change } as Parameters<typeof environmentScriptDeleteRefusal>[0])).toContain(reason);
  });

  it('is not held by sign-in records a removed scope left there: deleting the script removes them', () => {
    expect(environmentScriptDeleteRefusal({
      ...clear,
      copies: [{ scopeId: other, scriptRef: ref, moveId: SIGN_IN_RECORDS_MOVE_ID, state: 'eligible' }],
    } as Parameters<typeof environmentScriptDeleteRefusal>[0])).toBeNull();
  });

  it('is not held by a reaped scope, a done copy or a stranded one (#5537: only this call\'s own flag refuses)', () => {
    expect(environmentScriptDeleteRefusal({
      ...clear,
      scopes: [{ id: other, status: 'reaped', servingRef: ref }],
      copies: [{ scopeId: other, scriptRef: ref, state: 'done' }, { scopeId: other, scriptRef: ref, state: 'stranded' }],
    } as Parameters<typeof environmentScriptDeleteRefusal>[0])).toBeNull();
  });
});
