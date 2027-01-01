import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { UNREADABLE_SCOPE_ROWS_NAMED, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import {
  createCustomHostnameProvisioner,
  mapCfStatus,
  extractRecords,
  reconcilePendingHostnames,
  runHostnameIssuance,
  runPlatformHostnameHeal,
  HOSTNAME_ISSUANCE_FIRST_LOOK_MS,
  HOSTNAME_ISSUANCE_POLL_MS,
  type CustomHostnameProvisioner,
  type HostnameReconcileAdmin,
} from '../src/custom-hostnames.js';
import type { HostnameBinding, PlatformActorId } from '@substrat-run/contracts';

const ACTOR = 'staff:test' as PlatformActorId;

/** A Cloudflare custom-hostname result at various stages, minimal but real-shaped. */
const cfResult = (over: Record<string, unknown> = {}) => ({
  id: 'ch_123',
  hostname: 'legal.acme.com',
  status: 'pending',
  ssl: {
    status: 'pending_validation',
    validation_records: [{ txt_name: '_cf.legal.acme.com', txt_value: 'token-abc', status: 'pending' }],
  },
  ...over,
});

const envelope = (result: unknown, over: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ success: true, result, ...over }), { status: 200 });

describe('mapCfStatus', () => {
  it('maps both-active to active', () => {
    expect(mapCfStatus({ id: 'x', hostname: 'h', status: 'active', ssl: { status: 'active' } })).toEqual({
      status: 'active',
      note: null,
    });
  });
  it('maps mid-flight states to verifying', () => {
    expect(mapCfStatus(cfResult()).status).toBe('verifying');
    expect(mapCfStatus({ id: 'x', hostname: 'h', status: 'pending', ssl: { status: 'initializing' } }).status).toBe(
      'verifying',
    );
  });
  it('maps terminal-bad states to failed with a note', () => {
    const m = mapCfStatus({ id: 'x', hostname: 'h', status: 'blocked', verification_errors: ['nope'] });
    expect(m.status).toBe('failed');
    expect(m.note).toContain('nope');
  });
  it('defaults an unknown state to verifying, not failed', () => {
    expect(mapCfStatus({ id: 'x', hostname: 'h', status: 'brand_new_state' }).status).toBe('verifying');
  });
});

describe('extractRecords', () => {
  it('always includes the routing CNAME plus any DCV TXT, deduped', () => {
    const recs = extractRecords(
      cfResult({ ownership_verification: { type: 'txt', name: '_cf.legal.acme.com', value: 'dup' } }),
      'edge.substrat.run',
    );
    expect(recs[0]).toMatchObject({ type: 'hostname', name: 'legal.acme.com', value: 'edge.substrat.run' });
    const txts = recs.filter((r) => r.type === 'txt');
    // The ownership_verification name duplicates the ssl validation record — deduped.
    expect(txts).toHaveLength(1);
    expect(txts[0]).toMatchObject({ name: '_cf.legal.acme.com', value: 'token-abc' });
  });
});

describe('createCustomHostnameProvisioner', () => {
  const provisioner = (fetchFn: typeof fetch) =>
    createCustomHostnameProvisioner({
      zoneId: 'zone1',
      apiToken: 'tok',
      routingTarget: 'edge.substrat.run',
      fetch: fetchFn as never,
    });

  it('create POSTs to the zone custom_hostnames endpoint and returns issuance', async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://api.cloudflare.com/client/v4/zones/zone1/custom_hostnames');
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toMatchObject({ hostname: 'legal.acme.com', ssl: { method: 'txt' } });
      return envelope(cfResult());
    });
    const r = await provisioner(fetchFn as never).create('LEGAL.acme.com'); // upper-cased on the way in
    expect(r).toMatchObject({ customHostnameId: 'ch_123', status: 'verifying', note: null });
    expect(r.records.some((x) => x.type === 'txt')).toBe(true);
  });

  it('check GETs the hostname by id and maps active', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      expect(url).toBe('https://api.cloudflare.com/client/v4/zones/zone1/custom_hostnames/ch_123');
      return envelope(cfResult({ status: 'active', ssl: { status: 'active' } }));
    });
    const r = await provisioner(fetchFn as never).check('ch_123');
    expect(r.status).toBe('active');
  });

  it('throws with the CF error messages on a non-success envelope', async () => {
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ success: false, errors: [{ message: 'zone not enabled' }] }), { status: 403 }),
    );
    await expect(provisioner(fetchFn as never).create('x.acme.com')).rejects.toThrow(/zone not enabled/);
  });

  it('names the platform token, not the tenant DNS, on a create auth failure', async () => {
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ success: false, errors: [{ message: 'Authentication error' }] }), { status: 403 }),
    );
    await expect(provisioner(fetchFn as never).create('crm.acme.com')).rejects.toThrow(
      /SSL and Certificates: Edit/,
    );
  });

  const duplicate = () =>
    new Response(
      JSON.stringify({ success: false, errors: [{ code: 1406, message: 'Duplicate custom hostname found.' }] }),
      { status: 409 },
    );

  it('create adopts the zone\'s existing object on a 409 — a leaked one from a failed unbind', async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return duplicate();
      expect(url).toBe('https://api.cloudflare.com/client/v4/zones/zone1/custom_hostnames?hostname=legal.acme.com');
      return envelope([cfResult({ id: 'ch_leaked', status: 'active', ssl: { status: 'active' } })]);
    });
    const r = await provisioner(fetchFn as never).create('Legal.acme.com');
    expect(r).toMatchObject({ customHostnameId: 'ch_leaked', status: 'active', note: null });
  });

  it('create still fails on a 409 when the lookup finds no object of that exact name', async () => {
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST' ? duplicate() : envelope([cfResult({ id: 'ch_other', hostname: 'other.acme.com' })]),
    );
    await expect(provisioner(fetchFn as never).create('legal.acme.com')).rejects.toThrow(
      /\(409\): Duplicate custom hostname found/,
    );
  });

  it('remove tolerates a 404 as already-gone', async () => {
    const fetchFn = vi.fn(async () => new Response('', { status: 404 }));
    await expect(provisioner(fetchFn as never).remove('ch_gone')).resolves.toBeUndefined();
  });
});

describe('reconcilePendingHostnames', () => {
  const binding = (over: Partial<HostnameBinding>): HostnameBinding => ({
    hostname: 'legal.acme.com',
    tenantId: 't1' as HostnameBinding['tenantId'],
    scopeId: 's1' as HostnameBinding['scopeId'],
    verticalSlug: null,
    surface: 'app',
    region: null,
    status: 'verifying',
    statusNote: null,
    canonical: true,
    createdAt: '2026-07-29T00:00:00.000Z' as HostnameBinding['createdAt'],
    customHostnameId: 'ch_123',
    validationRecords: [],
    ...over,
  });

  /** An admin stub over a fixed row set — scopes dead only when listed as such. */
  const adminOver = (
    rows: HostnameBinding[],
    over: Partial<HostnameReconcileAdmin> = {},
  ): HostnameReconcileAdmin => ({
    listHostnames: async () => rows,
    setHostnameIssuance: async () => {},
    listScopes: async () => [],
    unbindHostname: async () => {},
    ...over,
  });

  it('polls verifying rows and records activation', async () => {
    const writes: { hostname: string; status: string }[] = [];
    const admin = adminOver([binding({})], {
      setHostnameIssuance: async (_a, hostname, fields) => {
        writes.push({ hostname, status: fields.status });
      },
    });
    const provisioner = {
      check: async () => ({ customHostnameId: 'ch_123', status: 'active' as const, note: null, records: [] }),
      create: vi.fn(),
      remove: vi.fn(),
    } as unknown as CustomHostnameProvisioner;

    const out = await reconcilePendingHostnames({ admin, actor: ACTOR, provisioner, isCustom: () => true });
    expect(out).toMatchObject({ polled: 1, activated: 1, failed: 0 });
    expect(writes).toEqual([{ hostname: 'legal.acme.com', status: 'active' }]);
  });

  it('retries create for a stuck pending custom row, skipping platform mints', async () => {
    const created: string[] = [];
    const admin = adminOver([
      binding({ hostname: 'legal.acme.com', status: 'pending', customHostnameId: null }),
      binding({ hostname: 'acme-app.substrat.run', status: 'pending', customHostnameId: null }),
    ]);
    const provisioner = {
      create: async (h: string) => {
        created.push(h);
        return { customHostnameId: 'ch_new', status: 'verifying' as const, note: null, records: [] };
      },
      check: vi.fn(),
      remove: vi.fn(),
    } as unknown as CustomHostnameProvisioner;

    const out = await reconcilePendingHostnames({
      admin,
      actor: ACTOR,
      provisioner,
      isCustom: (h) => !h.endsWith('.substrat.run'),
    });
    expect(out.created).toBe(1);
    expect(created).toEqual(['legal.acme.com']); // the platform mint was skipped
  });

  it('hands every row owed an issuance step or an orphan unbind to its tenant alarm, and still heals (K-69, #3540)', async () => {
    const owed = [
      binding({ hostname: 'poll.acme.com' }),
      binding({ hostname: 'create.acme.com', status: 'pending', customHostnameId: null }),
      binding({ hostname: 'retry.acme.com', status: 'failed', customHostnameId: null }),
    ];
    const orphan = binding({ hostname: 'gone.acme.com', scopeId: 's-dead' as HostnameBinding['scopeId'] });
    const unbound: string[] = [];
    const healed: string[] = [];
    const admin = adminOver([
      ...owed,
      binding({ hostname: 'done.acme.com', status: 'active' }),
      binding({ hostname: 'verdict.acme.com', status: 'failed', customHostnameId: 'ch_dead' }),
      orphan,
      binding({ hostname: 'acme-app.substrat.run', status: 'pending', customHostnameId: null }),
    ], {
      listScopes: async () => [{ id: 's-dead' as HostnameBinding['scopeId'] }],
      unbindHostname: async (_a, h) => { unbound.push(h); },
      setHostnameIssuance: async (_a, h) => { healed.push(h); },
    });
    const provisioner = { create: vi.fn(), check: vi.fn(), remove: vi.fn(async () => {}) } as unknown as CustomHostnameProvisioner;
    const handed: HostnameBinding[][] = [];

    const out = await reconcilePendingHostnames({
      admin, actor: ACTOR, provisioner,
      isCustom: (h) => !h.endsWith('.substrat.run'),
      handOver: async (rows) => { handed.push(rows); },
    });
    expect(handed).toEqual([[orphan, ...owed]]);
    expect(out).toMatchObject({ handedOver: 4, polled: 0, created: 0, orphaned: 0, healed: 1, errors: [] });
    expect(provisioner.create).not.toHaveBeenCalled();
    expect(provisioner.check).not.toHaveBeenCalled();
    expect(provisioner.remove).not.toHaveBeenCalled();
    expect(unbound).toEqual([]);
    expect(healed).toEqual(['acme-app.substrat.run']);
  });

  it("decides each alarm run from the row it re-reads (K-69, #3540)", async () => {
    const NOW = 1_000_000;
    const issuance = (status: 'active' | 'verifying' | 'failed') =>
      ({ customHostnameId: 'ch_new', status, note: null, records: [] });
    const run = async (row: HostnameBinding | undefined, answer: 'active' | 'verifying' | 'failed', scopeStatus = 'active') => {
      const provisioner = {
        create: vi.fn(async () => issuance(answer)),
        check: vi.fn(async () => issuance(answer)),
        remove: vi.fn(async () => {}),
      } as unknown as CustomHostnameProvisioner;
      const activated: string[] = [];
      const unbound: string[] = [];
      const next = await runHostnameIssuance({
        admin: {
          ...adminOver(row ? [row] : [], { unbindHostname: async (_a, h) => { unbound.push(h); } }),
          getScopeRecord: async () => ({ status: scopeStatus as 'active' }),
        },
        actor: ACTOR, provisioner, isCustom: (h) => !h.endsWith('.substrat.run'), now: () => NOW,
        onActivated: async (h) => { activated.push(h.hostname); },
      }, 't1' as HostnameBinding['tenantId'], 'legal.acme.com');
      return { next, activated, ...(unbound.length ? { unbound } : {}), calls: (provisioner.create as ReturnType<typeof vi.fn>).mock.calls.length + (provisioner.check as ReturnType<typeof vi.fn>).mock.calls.length };
    };
    // A create that lands is first polled a minute later; a poll still verifying waits the old quarter hour.
    expect(await run(binding({ status: 'pending', customHostnameId: null }), 'verifying'))
      .toEqual({ next: { at: NOW + HOSTNAME_ISSUANCE_FIRST_LOOK_MS }, activated: [], calls: 1 });
    expect(await run(binding({}), 'verifying')).toEqual({ next: { at: NOW + HOSTNAME_ISSUANCE_POLL_MS }, activated: [], calls: 1 });
    expect(await run(binding({}), 'active')).toEqual({ next: 'done', activated: ['legal.acme.com'], calls: 1 });
    expect(await run(binding({}), 'failed')).toEqual({ next: 'done', activated: [], calls: 1 });
    // Owed nothing any more: nothing is asked of Cloudflare. Its app gone, it is unbound, whatever its status.
    expect(await run(binding({ status: 'active' }), 'active')).toEqual({ next: 'done', activated: [], calls: 0 });
    expect(await run(undefined, 'active')).toEqual({ next: 'done', activated: [], calls: 0 });
    expect(await run(binding({}), 'active', 'archived')).toEqual({ next: 'done', activated: [], unbound: ['legal.acme.com'], calls: 0 });
    expect(await run(binding({ status: 'active', customHostnameId: null }), 'active', 'reaped'))
      .toEqual({ next: 'done', activated: [], unbound: ['legal.acme.com'], calls: 0 });
  });

  it("hands every platform mint owed a heal to its tenant alarm, apart from issuance (K-69, #3540)", async () => {
    const owed = [
      binding({ hostname: 'relic.substrat.run', customHostnameId: 'ch_relic' }),
      binding({ hostname: 'stuck.substrat.run', status: 'pending', customHostnameId: null }),
      binding({ hostname: 'set.substrat.run', status: 'failed', customHostnameId: null }),
    ];
    const unbound: string[] = [];
    const written: string[] = [];
    const admin = adminOver([
      ...owed,
      binding({ hostname: 'fine.substrat.run', status: 'active', customHostnameId: null }),
      binding({ hostname: 'gone.substrat.run', scopeId: 's-dead' as HostnameBinding['scopeId'], status: 'pending', customHostnameId: null }),
      binding({ hostname: 'legal.acme.com' }),
    ], {
      listScopes: async () => [{ id: 's-dead' as HostnameBinding['scopeId'] }],
      unbindHostname: async (_a, h) => { unbound.push(h); },
      setHostnameIssuance: async (_a, h) => { written.push(h); },
    });
    const provisioner = {
      create: vi.fn(),
      check: vi.fn(async () => ({ customHostnameId: 'ch_123', status: 'active' as const, note: null, records: [] })),
      remove: vi.fn(async () => {}),
    } as unknown as CustomHostnameProvisioner;
    const handed: HostnameBinding[][] = [];

    // Issuance left to the pass: only the heal is the tenants'.
    const out = await reconcilePendingHostnames({
      admin, actor: ACTOR, provisioner,
      isCustom: (h) => !h.endsWith('.substrat.run'),
      handOverHeals: async (rows) => { handed.push(rows); },
    });
    expect(handed).toEqual([owed]);
    expect(out).toMatchObject({ healsHandedOver: 3, healed: 0, polled: 1, activated: 1, orphaned: 1, errors: [] });
    expect(provisioner.remove).not.toHaveBeenCalled();
    expect(unbound).toEqual(['gone.substrat.run']);
    expect(written).toEqual(['legal.acme.com']);

    // A handoff that throws is one error of the pass, and heals nothing in its place.
    const failing = await reconcilePendingHostnames({
      admin, actor: ACTOR, provisioner,
      isCustom: (h) => !h.endsWith('.substrat.run'),
      handOverHeals: async () => { throw new Error('object unreachable'); },
    });
    expect(failing).toMatchObject({ healsHandedOver: 0, healed: 0 });
    expect(failing.errors).toEqual([{ hostname: '*', error: expect.stringContaining('object unreachable') }]);
  });

  it("decides each heal on the alarm from the row it re-reads (K-69, #3540)", async () => {
    const run = async (row: HostnameBinding | undefined, scopeStatus: string | null = 'active') => {
      const writes: { hostname: string; fields: Parameters<HostnameReconcileAdmin['setHostnameIssuance']>[2] }[] = [];
      const removed: string[] = [];
      const next = await runPlatformHostnameHeal({
        admin: {
          ...adminOver(row ? [row] : [], { setHostnameIssuance: async (_a, hostname, fields) => { writes.push({ hostname, fields }); } }),
          getScopeRecord: async () => (scopeStatus ? { status: scopeStatus as 'active' } : undefined),
        },
        actor: ACTOR,
        provisioner: { remove: async (id: string) => { removed.push(id); } },
        isCustom: (h) => !h.endsWith('.substrat.run'),
      }, 't1' as HostnameBinding['tenantId'], row?.hostname ?? 'gone.substrat.run');
      return { next, writes, removed };
    };
    // Owed: the relic's Cloudflare object is released and the row flipped active, relics cleared.
    expect(await run(binding({ hostname: 'relic.substrat.run', customHostnameId: 'ch_relic', validationRecords: [
      { type: 'hostname', name: 'relic.substrat.run', value: 'cname.substrat.run', status: 'active' },
    ] }))).toEqual({
      next: 'done',
      writes: [{ hostname: 'relic.substrat.run', fields: { status: 'active', note: null, customHostnameId: null, validationRecords: [] } }],
      removed: ['ch_relic'],
    });
    // Owed nothing any more (active, unbound, a custom domain), or its app is gone or archived: nothing is written.
    const none = { next: 'done', writes: [], removed: [] };
    expect(await run(binding({ hostname: 'fine.substrat.run', status: 'active', customHostnameId: null }))).toEqual(none);
    expect(await run(undefined)).toEqual(none);
    expect(await run(binding({ status: 'pending', customHostnameId: null }))).toEqual(none);
    expect(await run(binding({ hostname: 'stuck.substrat.run', status: 'pending', customHostnameId: null }), 'archived')).toEqual(none);
    expect(await run(binding({ hostname: 'stuck.substrat.run', status: 'pending', customHostnameId: null }), null)).toEqual(none);
  });

  it('retries create for a failed row with no CF id (create never landed), not a failed row with one', async () => {
    const created: string[] = [];
    const admin = adminOver([
      // A create that never landed (e.g. token without the permission) — retriable.
      binding({ hostname: 'crm.acme.com', status: 'failed', customHostnameId: null }),
      // A real validation verdict from CF — terminal for the sweep.
      binding({ hostname: 'dead.acme.com', status: 'failed', customHostnameId: 'ch_dead' }),
    ]);
    const provisioner = {
      create: async (h: string) => {
        created.push(h);
        return { customHostnameId: 'ch_new', status: 'verifying' as const, note: null, records: [] };
      },
      check: vi.fn(),
      remove: vi.fn(),
    } as unknown as CustomHostnameProvisioner;

    const out = await reconcilePendingHostnames({ admin, actor: ACTOR, provisioner, isCustom: () => true });
    expect(out.created).toBe(1);
    expect(created).toEqual(['crm.acme.com']);
  });

  it('heals a platform mint stranded in custom issuance — active, relics cleared, CF object released (#423)', async () => {
    // The #423 shape: a deployment with PLATFORM_BASE_DOMAINS unset classified its own
    // mint as a custom domain — CF object created, publish-these-records emitted, row
    // stuck `verifying` while the router refused it.
    const writes: { hostname: string; fields: Parameters<HostnameReconcileAdmin['setHostnameIssuance']>[2] }[] = [];
    const removed: string[] = [];
    const admin = adminOver(
      [
        binding({
          hostname: 'example-issuer.global.substrat.run',
          customHostnameId: 'ch_relic',
          validationRecords: [
            { type: 'hostname', name: 'example-issuer.global.substrat.run', value: 'cname.substrat.run', status: 'active' },
          ],
        }),
      ],
      {
        setHostnameIssuance: async (_a, hostname, fields) => {
          writes.push({ hostname, fields });
        },
      },
    );
    const provisioner = {
      check: vi.fn(),
      create: vi.fn(),
      remove: async (id: string) => {
        removed.push(id);
      },
    } as unknown as CustomHostnameProvisioner;

    const out = await reconcilePendingHostnames({
      admin,
      actor: ACTOR,
      provisioner,
      isCustom: (h) => !h.endsWith('.substrat.run'),
    });
    expect(out).toMatchObject({ healed: 1, polled: 0 });
    // Flipped active with every issuance relic cleared — no surface can ever again
    // tell the user to publish DNS on the platform's own zone for this row.
    expect(writes).toEqual([
      {
        hostname: 'example-issuer.global.substrat.run',
        fields: { status: 'active', note: null, customHostnameId: null, validationRecords: [] },
      },
    ]);
    expect(removed).toEqual(['ch_relic']); // the leaked CF object is released
    expect(provisioner.check).not.toHaveBeenCalled(); // never polled as if custom
  });

  it('contains a per-row failure without sinking the pass', async () => {
    const admin = adminOver([binding({})]);
    const provisioner = {
      check: async () => {
        throw new Error('cloudflare 500');
      },
      create: vi.fn(),
      remove: vi.fn(),
    } as unknown as CustomHostnameProvisioner;
    const out = await reconcilePendingHostnames({ admin, actor: ACTOR, provisioner, isCustom: () => true });
    expect(out.errors).toEqual([{ hostname: 'legal.acme.com', error: 'cloudflare 500' }]);
  });

  it('unbinds every row of an archived/reaped scope — never heals it back to active', async () => {
    // The delete-an-app shape: the scope is archived but its rows survived — the
    // active default mint lingers on the Domains page, and before the orphan pass
    // the heal below would flip a `failed` mint straight back to `active`.
    const unbound: string[] = [];
    const removed: string[] = [];
    const issuanceWrites = vi.fn(async () => {});
    const admin = adminOver(
      [
        binding({ hostname: 'crm-h0qds9.global.substrat.run', status: 'active', customHostnameId: null, scopeId: 'dead' as HostnameBinding['scopeId'] }),
        binding({ hostname: 'crm.acme.se', status: 'verifying', customHostnameId: 'ch_dead', scopeId: 'dead' as HostnameBinding['scopeId'] }),
        binding({ hostname: 'live-app.global.substrat.run', status: 'active', customHostnameId: null }),
      ],
      {
        listScopes: async (_a, filter) => {
          expect(filter?.status).toEqual(['archiving', 'archived', 'reaped']);
          return [{ id: 'dead' as HostnameBinding['scopeId'] }];
        },
        unbindHostname: async (_a, hostname) => {
          unbound.push(hostname);
        },
        setHostnameIssuance: issuanceWrites,
      },
    );
    const provisioner = {
      check: vi.fn(),
      create: vi.fn(),
      remove: async (id: string) => {
        removed.push(id);
      },
    } as unknown as CustomHostnameProvisioner;

    const out = await reconcilePendingHostnames({
      admin,
      actor: ACTOR,
      provisioner,
      isCustom: (h) => !h.endsWith('.substrat.run'),
    });
    expect(out).toMatchObject({ orphaned: 2, healed: 0, polled: 0, created: 0 });
    // Both dead-scope rows go — whatever their status — and the CF object is released first.
    expect(unbound.sort()).toEqual(['crm-h0qds9.global.substrat.run', 'crm.acme.se']);
    expect(removed).toEqual(['ch_dead']);
    // The live scope's active row is untouched; nothing was polled or re-issued.
    expect(issuanceWrites).not.toHaveBeenCalled();
    expect(provisioner.check).not.toHaveBeenCalled();
  });

  it('does not count a name the unbind keeps as orphaned', async () => {
    const admin = adminOver(
      [binding({ hostname: 'crm-h0qds9.global.substrat.run', status: 'active', customHostnameId: null, scopeId: 'dead' as HostnameBinding['scopeId'] })],
      { listScopes: async () => [{ id: 'dead' as HostnameBinding['scopeId'] }], unbindHostname: async () => 'kept' },
    );
    const provisioner = { check: vi.fn(), create: vi.fn(), remove: vi.fn() } as unknown as CustomHostnameProvisioner;

    const out = await reconcilePendingHostnames({ admin, actor: ACTOR, provisioner, isCustom: () => false });
    expect(out).toMatchObject({ orphaned: 0, errors: [] });
  });
});

/**
 * The orphan pass over a real directory holding an archived scope whose row does not read as a
 * scope (an empty vertical stored before provisioning refused one). The read steps over the row
 * and names it, and its hostnames are orphaned like any dead scope's, instead of the strict read
 * failing the whole pass.
 */
describe('reconcilePendingHostnames over a directory with an unreadable dead scope', () => {
  const staff = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  const provisioner = { check: vi.fn(), create: vi.fn(), remove: vi.fn(async () => {}) } as unknown as CustomHostnameProvisioner;

  /** An active scope with one platform hostname, optionally archived and its vertical stored as given. */
  const scopeWithHostname = async (hostname: string, opts: { archive?: boolean; storedVertical?: string } = {}) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: 'todo' });
    await host.admin.activateScope(staff, tenant, s);
    await host.admin.bindHostname(staff, { hostname, tenantId: tenant, scopeId: s, surface: 'app', region: null, canonical: true });
    if (opts.archive) await host.admin.archiveScope(staff, tenant, s);
    if (opts.storedVertical !== undefined) {
      (host as unknown as { directory: { prepare(q: string): { run(...a: unknown[]): unknown } } }).directory
        .prepare('UPDATE scopes SET vertical = ? WHERE scope_id = ?')
        .run(opts.storedVertical, s);
    }
    return s;
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-hostnames-unreadable-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: tenant, slug: 'acme', name: 'Acme' });
  });
  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const pass = (admin: HostnameReconcileAdmin = host.admin) =>
    reconcilePendingHostnames({ admin, actor: staff, provisioner, isCustom: () => false });

  it('orphans the hostnames of an unreadable archived scope, names it once, and leaves a live one bound', async () => {
    const dead = await scopeWithHostname('dead-app.global.substrat.run', { archive: true, storedVertical: '' });
    await scopeWithHostname('live-app.global.substrat.run');

    const out = await pass();

    expect(out.orphaned).toBe(1);
    expect(out.unreadableScopes).toEqual([{ scopeId: dead, tenantId: tenant, fields: ['vertical'] }]);
    expect(out.unreadableScopesUnnamed).toBe(0);
    expect(out.errors).toEqual([]);
    expect((await host.admin.listHostnames(staff)).map((h) => h.hostname)).toEqual(['live-app.global.substrat.run']);
  });

  it("a tenant's alarm unbinds the hostname of an unreadable archived scope, and leaves an unreadable live one bound (K-69)", async () => {
    await scopeWithHostname('dead-app.global.substrat.run', { archive: true, storedVertical: '' });
    await scopeWithHostname('live-app.global.substrat.run', { storedVertical: '' });
    const run = (hostname: string, admin: typeof host.admin = host.admin) =>
      runHostnameIssuance({ admin, actor: staff, provisioner, isCustom: () => false }, tenant, hostname);

    expect(await run('dead-app.global.substrat.run')).toBe('done');
    expect(await run('live-app.global.substrat.run')).toBe('done');
    expect((await host.admin.listHostnames(staff)).map((h) => h.hostname)).toEqual(['live-app.global.substrat.run']);
    // A host without the tolerant read still refuses, so the run is tried again rather than guessed.
    const { listScopesReadable: _readable, ...strict } = host.admin;
    await expect(run('live-app.global.substrat.run', strict as typeof host.admin)).rejects.toThrow();
  });

  it('names at most the sweep cap of unreadable rows a pass and counts the rest, orphaning all of them', async () => {
    const dead: string[] = [];
    for (let i = 0; i < UNREADABLE_SCOPE_ROWS_NAMED + 2; i++) {
      dead.push(await scopeWithHostname(`dead-${i}.global.substrat.run`, { archive: true, storedVertical: '' }));
    }

    const out = await pass();

    expect(out.unreadableScopes).toHaveLength(UNREADABLE_SCOPE_ROWS_NAMED);
    expect(out.unreadableScopesUnnamed).toBe(2);
    for (const u of out.unreadableScopes) expect(u).toEqual({ scopeId: expect.any(String), tenantId: tenant, fields: ['vertical'] });
    expect(out.orphaned).toBe(dead.length);
  });

  it('orphans a readable archived scope the same way, naming nothing', async () => {
    await scopeWithHostname('dead-app.global.substrat.run', { archive: true });
    const out = await pass();
    expect(out).toMatchObject({ orphaned: 1, unreadableScopes: [], errors: [] });
  });

  it('a host without listScopesReadable is read strictly, as before', async () => {
    await scopeWithHostname('dead-app.global.substrat.run', { archive: true, storedVertical: '' });
    const { listScopesReadable: _readable, ...strict } = host.admin;
    await expect(pass(strict as HostnameReconcileAdmin)).rejects.toThrow();
  });
});
