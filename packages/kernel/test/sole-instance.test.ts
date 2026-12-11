import { describe, expect, it } from 'vitest';
import { errorCodeOf, scopeId, tenantId, type VerticalResolution } from '@substrat-run/contracts';
import { ulid } from '../src/ulid.js';
import { importCursorSourceOf } from '../src/vertical-events.js';

/**
 * K-64 (#3625): the replay lever reads an edge's ends by the sweep's rule. Of several live installs a
 * resolution names the home scope (`among`); the lever takes it only with `homeScope` on, the setting
 * the sweep reads as `homeScopeEnds`, so a move is never recorded on an edge no pass runs.
 */
describe("the replay lever's ends among several installs", () => {
  const t = tenantId.parse(ulid());
  const homeBoard = scopeId.parse(ulid());
  const homeCrm = scopeId.parse(ulid());
  const resolve = async (_t: unknown, vertical: string): Promise<VerticalResolution> => ({
    outcome: 'resolved',
    instance: { tenantId: t, vertical, scopeId: vertical === 'acme/board' ? homeBoard : homeCrm },
    among: 2,
  }) as VerticalResolution;
  const consumer = { tenantId: t, scopeId: homeBoard, vertical: 'acme/board' };

  it('refuses the home scope chosen among several by default, and takes it with homeScope on', async () => {
    const refused = await importCursorSourceOf(resolve, consumer, 'acme/crm').then(() => undefined, (e: unknown) => e);
    expect(errorCodeOf(refused)).toBe('precondition_failed');
    await expect(importCursorSourceOf(resolve, consumer, 'acme/crm', { homeScope: true })).resolves.toEqual({ vertical: 'acme/crm', scopeId: homeCrm });
    // A second install is still no end with it on: the home scope is.
    const second = { ...consumer, scopeId: scopeId.parse(ulid()) };
    const notHome = await importCursorSourceOf(resolve, second, 'acme/crm', { homeScope: true }).then(() => undefined, (e: unknown) => e);
    expect(errorCodeOf(notHome)).toBe('precondition_failed');
  });
});
