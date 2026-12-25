import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { DeploymentWireAuth, WireAuthRecord } from '@substrat-run/contracts';
import { DEPLOYMENT_WIRE_AUTH_DDL, deploymentPlatformHostOf, writeDeploymentWireAuth } from '../src/deployment-wire-auth.js';
import type { SwitchSql } from '../src/system-switch.js';

/**
 * K-64 (#4187): the router reads, by the script a dispatch named, the platform host build the last upload
 * of that script recorded. The record is the uploader's (`writeDeploymentWireAuth`), so the read answers
 * what the upload carried, for the app it was for, and nothing for a script with no record.
 */
describe('deploymentPlatformHostOf (K-64, #4187)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE verticals (slug TEXT PRIMARY KEY); INSERT INTO verticals VALUES ('docs'); ${DEPLOYMENT_WIRE_AUTH_DDL}`);
  const sql: SwitchSql = {
    all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
    run: (q, ...p) => void db.prepare(q).run(...p),
  };
  const record = (extra: Partial<WireAuthRecord> = {}): WireAuthRecord => ({
    envelope: null,
    entrySkipped: 'no entry',
    state: 'legacy-only',
    audience: null,
    routerKids: [],
    platformKids: [],
    withheld: 'unconfigured',
    ...extra,
  });
  const write = (deploymentRef: string, rec: WireAuthRecord): void => {
    const row: DeploymentWireAuth = { deploymentRef, verticalSlug: 'docs', versionId: null, record: rec, recordedAt: '2026-12-24T00:00:00.000Z' as never };
    expect(writeDeploymentWireAuth(sql, row)).toBe(true);
  };

  it('answers the digest the last upload recorded, null for a release on its own entry, and nothing without a record', () => {
    const digest = 'd'.repeat(64);
    write('docs-serving', record({ platformHost: { digest } }));
    expect(deploymentPlatformHostOf(sql, 'docs-serving')).toEqual({ verticalSlug: 'docs', digest });
    // A later upload of the same script on the app's own entry replaces it: the record is the last upload's.
    write('docs-serving', record());
    expect(deploymentPlatformHostOf(sql, 'docs-serving')).toEqual({ verticalSlug: 'docs', digest: null });
    expect(deploymentPlatformHostOf(sql, 'docs-other')).toBeUndefined();
  });
});
