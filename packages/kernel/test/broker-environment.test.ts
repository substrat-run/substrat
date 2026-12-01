/**
 * #3639 (D-83): a broker per (tenant, app, environment). Production's keeps the name, the lake rows
 * and the telemetry it had before environments, byte for byte; a named environment's cannot share
 * any of them; and the rule that picks a scope's environment from its record is the directory's.
 */
import { describe, expect, it } from 'vitest';
import { PRODUCTION_ENVIRONMENT, type Scope } from '@substrat-run/contracts';
import { deliveryEnvironmentOf, environmentOfPreviewSlug, previewScopeSlug } from '../src/app-environments.js';
import { brokerLakeRows, type BrokerCountDay } from '../src/broker-counts.js';
import { brokerDataPoint, BROKER_DATA_POINT_LAYOUT } from '../src/broker-telemetry.js';
import { brokerIdsOf, brokerName } from '../src/delivery-broker.js';

const T = '01JTENANT0000000000000000A';

describe('a broker per environment (#3639)', () => {
  it("keeps production's name, and gives a named environment one no app or environment can share", () => {
    expect(brokerName(T, 'crm')).toBe(`${T}/crm`);
    expect(brokerName(T, 'crm', PRODUCTION_ENVIRONMENT)).toBe(`${T}/crm`);
    expect(brokerName(T, 't-acme/crm', null)).toBe(`${T}/t-acme/crm`);
    expect(brokerName(T, 't-acme/crm', 'staging')).toBe(`${T}/t-acme/crm@staging`);
    // The inverse: production's names no environment, as its points and comparisons did before.
    expect(brokerIdsOf(`${T}/t-acme/crm`)).toEqual({ tenantId: T, app: 't-acme/crm' });
    expect(brokerIdsOf(brokerName(T, 't-acme/crm', 'staging'))).toEqual({ tenantId: T, app: 't-acme/crm', environment: 'staging' });
    expect(brokerIdsOf(undefined)).toEqual({ tenantId: '', app: '' });
  });

  it("ships production's counts exactly as before, and a named environment's under its own key", () => {
    const day: BrokerCountDay = { day: '2026-12-01', tenantId: T, scopeId: 's', channel: 'event', receiver: 'r', outcome: 'delivered', n: 3, shipped: 0 };
    const [prod] = brokerLakeRows([day], 'crm', 'at');
    expect(prod!.rowKey).toBe(JSON.stringify(['2026-12-01', T, 'crm', 's', 'event', 'r', 'delivered']));
    expect(prod!.row).toBe(JSON.stringify({ day: '2026-12-01', tenant_id: T, app: 'crm', scope_id: 's', channel: 'event', receiver: 'r', outcome: 'delivered', n: 3 }));
    expect(brokerLakeRows([day], 'crm', 'at', PRODUCTION_ENVIRONMENT)).toEqual([prod]);
    const [named] = brokerLakeRows([day], 'crm', 'at', 'staging');
    expect(named!.rowKey).not.toBe(prod!.rowKey);
    expect(JSON.parse(named!.row)).toMatchObject({ app: 'crm', environment: 'staging' });
  });

  it("writes a named environment's points with its name, and production's with the field empty", () => {
    const at = BROKER_DATA_POINT_LAYOUT.blobs.findIndex((f) => f.name === 'substrat.environment');
    const state = { tenantId: T, app: 'crm', depth: 0, oldestAt: null, oldestAgeMs: 0, pausedReceivers: 0, deadLetters: 0 };
    expect(brokerDataPoint(state).blobs[at]).toBe('');
    expect(brokerDataPoint({ ...state, environment: 'staging' }).blobs[at]).toBe('staging');
  });

  it("picks a scope's environment as the directory does: an install production's, an environment's own scope its name, every other none", () => {
    const base = { vertical: 't-acme/crm', status: 'active', kind: 'crm', forkedFrom: null, slug: 'crm' } as const;
    const preview = { ...base, kind: 'preview', slug: previewScopeSlug('t-acme/crm', 'staging'), forkedFrom: 'S1' } as unknown as Scope;
    expect(deliveryEnvironmentOf(base as unknown as Scope)).toBe(PRODUCTION_ENVIRONMENT);
    expect(deliveryEnvironmentOf(preview, 'own')).toBe('staging');
    expect(deliveryEnvironmentOf(preview, 'none')).toBeNull();
    // Not asked is none: a caller that cannot name an environment's broker never reads the reach.
    expect(deliveryEnvironmentOf(preview)).toBeNull();
    expect(deliveryEnvironmentOf({ ...base, status: 'suspended' } as unknown as Scope)).toBeNull();
    expect(deliveryEnvironmentOf(undefined)).toBeNull();
    expect(environmentOfPreviewSlug('t-acme/crm', 'crm--')).toBeNull();
    expect(environmentOfPreviewSlug('t-acme/crm', 'other--staging')).toBeNull();
  });
});
