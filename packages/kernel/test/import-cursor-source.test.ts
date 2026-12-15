import { describe, expect, it } from 'vitest';
import { errorCodeOf, scopeId, tenantId, type VerticalResolution } from '@substrat-run/contracts';
import { ulid } from '../src/ulid.js';
import { importCursorSourceOf } from '../src/vertical-events.js';

/**
 * K-64 (#3625): the replay lever reads an edge's ends by the sweep's rule. Of several live installs
 * that is the home scope, so a move is never recorded on an edge no pass runs.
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

  it('takes the home scope of each app, and refuses a second install', async () => {
    await expect(importCursorSourceOf(resolve, consumer, 'acme/crm')).resolves.toEqual({ vertical: 'acme/crm', scopeId: homeCrm });
    const second = { ...consumer, scopeId: scopeId.parse(ulid()) };
    const refused = await importCursorSourceOf(resolve, second, 'acme/crm').then(() => undefined, (e: unknown) => e);
    expect(errorCodeOf(refused)).toBe('precondition_failed');
  });
});
