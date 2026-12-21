import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { MODULES, provisionDashboard, type DashboardNode } from '../src/index.js';
import { PROVIDER } from '../src/account.js';
import { sendServingNotice } from '../src/billing-notices.js';
import { senderFor } from '../src/email.js';

/**
 * D-88's serving notices (#3186): the control plane names the team, and the dashboard mails its
 * active owners off the team's own roster, so no address crosses into the control plane.
 */
describe('BillingNotices (D-88)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let node: DashboardNode;
  const staff = platformActorId.parse(ulid());
  const stop = (payer: string) => ({
    payer, kind: 'stop', month: '2026-12', usedUsd: '50.4', ceilingUsd: '50', heldUntil: '2027-01-01T00:00:00.000Z',
  });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dash-billing-notices-'));
    host = new SqliteScopeHost({ dir });
    for (const m of MODULES) host.registerModule(m);
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    node = await provisionDashboard(host, {
      tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), owner: principalId.parse(ulid()), slug: 'acme', name: 'Acme',
    });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sam', principal: node.principal, tenantId: node.tenantId, scopeId: node.scopeId });
    const scope = await host.getScope(node.principal, node.tenantId, node.scopeId);
    await scope.invoke('dashboard/init-team', { orgId: ulid(), ownerEmail: 'owner@acme.test' });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("mails a stop to the team's active owners, read off its roster", async () => {
    const transport = new MockEmailTransport();
    const out = await sendServingNotice({ host, staff, transport, from: senderFor({}) }, stop(node.tenantId));
    expect(out).toEqual({ sent: 1, owners: 1 });
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]).toMatchObject({ to: [{ email: 'owner@acme.test' }], subject: "Acme's apps are paused: the month reached $50.00" });
    expect(transport.sent[0]!.text).toContain('They resume on January 1, or within about five minutes of a card being added in Billing.');
  });

  it('mails a pause of background work at the allowance, saying reads go on and nothing is deleted', async () => {
    const transport = new MockEmailTransport();
    const pause = { ...stop(node.tenantId), kind: 'pause', usedUsd: '5.2', allowanceUsd: '5' };
    expect(await sendServingNotice({ host, staff, transport, from: senderFor({}) }, pause)).toEqual({ sent: 1, owners: 1 });
    expect(transport.sent[0]).toMatchObject({ subject: "Acme's background work is paused: the month reached its $5.00 free allowance" });
    expect(transport.sent[0]!.text).toContain(
      'Background work and new builds are paused until you add a card in Billing or the month turns on January 1. Your apps keep answering reads, and nothing is deleted.',
    );
    // A pause names its allowance; a stop does not.
    await expect(sendServingNotice({ host, staff, transport, from: senderFor({}) }, { ...pause, allowanceUsd: undefined })).rejects.toThrow();
  });

  it('refuses a notice it cannot parse before reading anything', async () => {
    const transport = new MockEmailTransport();
    await expect(sendServingNotice({ host, staff, transport, from: senderFor({}) }, { ...stop(node.tenantId), heldUntil: null })).rejects.toThrow();
    expect(transport.sent).toHaveLength(0);
  });
});
