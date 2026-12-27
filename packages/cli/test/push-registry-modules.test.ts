import { manifestDelegation } from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';
import { built, pushed, vertical } from './push-harness.js';

describe.runIf(built)('push carries its loaded module permission declarations (#2446)', () => {
  it('ships each module beside the registry derived from it', () => {
    const manifest = pushed(vertical([
      { id: '@acme/engine-work', reserved: true },
      { id: 'helpdesk', ownerGrants: ['helpdesk:read'] },
    ]));
    expect(manifest.modules).toEqual([
      // `connections` (#2732), `delegations` (#3161), `offers` (D-89) and `peerApps` (D-89 Q5) on every module, empty when it declares none:
      // absent marks an older CLI.
      { id: '@acme/engine-work', permissions: [{ key: 'engine-work:read', description: 'Read', holder: 'system' }], connections: [], delegations: [], offers: [], peerApps: [] },
      { id: 'helpdesk', permissions: [{ key: 'helpdesk:read', description: 'Read' }], ownerGrants: ['helpdesk:read'], connections: [], delegations: [], offers: [], peerApps: [] },
    ]);
    expect(manifest.registry.permissions.map(({ key, declaredBy }) => ({ key, declaredBy }))).toEqual([
      { key: 'engine-work:read', declaredBy: ['@acme/engine-work'] },
      { key: 'helpdesk:read', declaredBy: ['helpdesk'] },
    ]);
  });
});

describe.runIf(built)("push carries the person's own keys as the form they are (#3360)", () => {
  it('sends `own` on the module and the registry row, never spread into a list', () => {
    const manifest = pushed(vertical([{ id: 'helpdesk', delegations: [{ actor: 'todo', permissions: 'own', channels: ['mcp', 'peer'] }] }]));
    expect(manifest.modules?.[0]?.delegations).toEqual([{ actor: 'todo', permissions: 'own', channels: ['mcp', 'peer'] }]);
    expect(manifest.registry.delegations).toEqual([{ actor: 'todo', permissions: 'own', channels: ['mcp', 'peer'], declaredBy: ['helpdesk'] }]);
  });
});

describe.runIf(built)('push carries each module\'s offers (D-89 row 14 step 3-2)', () => {
  it('sends the offer on the module beside the registry row built from it', () => {
    const offer = { contract: '@acme/lists@1', operations: ['helpdesk/read'], permissions: ['helpdesk:read'] };
    const manifest = pushed(vertical([{ id: 'helpdesk', offers: [offer] }]));
    expect(manifest.modules?.[0]?.offers).toEqual([offer]);
    expect(manifest.registry.offers).toEqual([{ ...offer, declaredBy: ['helpdesk'] }]);
  });
});

describe.runIf(built)('push carries a delegation that names a contract (D-89)', () => {
  it('sends `contract` on the module row, so the control plane\'s parse admits it', () => {
    const delegation = { contract: '@acme/lists@1', permissions: ['helpdesk:read'], channels: ['peer'] };
    const offers = [{ contract: '@acme/lists@1', operations: ['helpdesk/read'], permissions: ['helpdesk:read'] }];
    const manifest = pushed(vertical([{ id: 'helpdesk', offers, delegations: [delegation] }]));
    const sent = manifest.modules?.[0]?.delegations ?? [];
    expect(sent).toEqual([delegation]);
    // What the control plane parses each module's rows with (`deployModuleDeclaration`): actor xor contract.
    for (const row of sent) expect(manifestDelegation.safeParse(row).success).toBe(true);
    expect(manifest.registry.delegations).toEqual([expect.objectContaining({ contract: '@acme/lists@1', declaredBy: ['helpdesk'] })]);
  });
});

describe.runIf(built)('push carries each module\'s connection landings (#2732)', () => {
  it('sends the mode beside the registry row, so the control plane can hold one to the other', () => {
    const manifest = pushed(vertical([{
      id: 'helpdesk',
      connections: [{ provider: 'planima', operation: 'helpdesk/record-plan', permission: 'helpdesk:read', bind: 'on-request' }],
    }]));
    expect(manifest.modules?.[0]?.connections).toEqual([{ provider: 'planima', bind: 'on-request' }]);
    expect(manifest.registry.connections).toEqual([expect.objectContaining({ provider: 'planima', bind: 'on-request' })]);
  });
});

describe.runIf(built)("push carries a vertical's connectors (vertical-connectors.md §7.1)", () => {
  const DECL = {
    provider: 'acme.docbox',
    label: 'docbox',
    description: 'A document box.',
    fields: [{ key: 'password', label: 'Password', secret: true, sentTo: { hosts: [] } }],
    grants: ['helpdesk:read'],
    events: [],
    sweeps: true,
    binds: false,
    dispatches: false,
  };

  it('sends the declarations, and their standing grants in the registry the digest covers', () => {
    const without = pushed(vertical([{ id: 'helpdesk' }]));
    expect(without).not.toHaveProperty('connectors');
    expect(without.registry).not.toHaveProperty('connectors');
    const manifest = pushed(vertical([{ id: 'helpdesk' }], undefined, { connectors: [DECL] }));
    expect(manifest.connectors).toEqual([DECL]);
    expect(manifest.registry.connectors).toEqual([{ provider: 'acme.docbox', grants: ['helpdesk:read'] }]);
    expect(manifest.digests.permission).not.toBe(without.digests.permission);
  });

  it('carries a field that reaches the typed address, and it alone moves the digest (D-98)', () => {
    const endpoint = { key: 'endpoint', label: 'Server address', secret: false };
    const push = (field: object) => pushed(vertical([{ id: 'helpdesk' }], undefined, { connectors: [{ ...DECL, fields: [field, ...DECL.fields] }] }));
    const plain = push(endpoint);
    const typed = push({ ...endpoint, reaches: true });
    expect(plain.registry.connectors).toEqual([{ provider: 'acme.docbox', grants: ['helpdesk:read'] }]);
    expect(typed.registry.connectors).toEqual([{ provider: 'acme.docbox', grants: ['helpdesk:read'], reachesTypedHost: true }]);
    expect(typed.digests.permission).not.toBe(plain.digests.permission);
  });
});
