/**
 * D-90 on the pure host: a synchronous call one app makes to another as itself may only read. The
 * router holds such a call to the target's declared queries behind `PEER_CALLS_QUERY_ONLY`, and
 * `substrat serve` behind `--peer-query-only`; the local broker is the third transport, and holds it
 * the same way behind `holdToQueries`, off by default. Whatever the switch says, the broker reports
 * each call made as the app, and whether the target declares the operation a query, so a harness
 * reads which calls the hold would refuse before it turns it on.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errorCodeOf,
  moduleManifest,
  peerCommandRefusedMessage,
  permissionKey,
  platformActorId,
  scopeId,
  tenantId,
  type ScopeId,
} from '@substrat-run/contracts';
import { assertAllowed, ulid, type OperationHandler } from '@substrat-run/kernel';
import { testOperations } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';
import { createLocalVerticalBroker, type LocalAppCall } from '../src/vertical-broker.js';

const TARGET = 'acme/answers';
const CALLER = 'acme/asks';
const USE = permissionKey.parse('asked:use');

const search: OperationHandler<undefined, unknown> = async (ctx) => {
  assertAllowed(await ctx.check(USE));
  return ctx.sql.query<{ id: string }>('SELECT id FROM asked_rows ORDER BY id');
};
const change: OperationHandler<{ id: string }, unknown> = async (ctx, input) => {
  assertAllowed(await ctx.check(USE));
  ctx.sql.exec('INSERT INTO asked_rows (id) VALUES (?)', [input.id]);
  return { changed: true };
};

const askedMod = {
  manifest: moduleManifest.parse({
    id: '@test/asked',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'asked:use', description: 'ask and change' }],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'asked',
    peers: [{ vertical: CALLER, operations: ['asked/search', 'asked/change'], permissions: ['asked:use'] }],
  }),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE asked_rows (id TEXT PRIMARY KEY)' }],
  ...testOperations(
    {
      'asked/search': search as OperationHandler<never, unknown>,
      'asked/change': change as OperationHandler<never, unknown>,
    },
    { queries: ['asked/search'] },
  ),
};

const refusal = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (e: unknown) => e);

describe('the local broker holds a call made as the app to reads, behind a switch (D-90)', () => {
  const dirs: string[] = [];
  const hostIn = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(dir);
    return new SqliteScopeHost({ dir });
  };
  const target = hostIn('substrat-hold-target-');
  const callers = hostIn('substrat-hold-caller-');
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  let answers: ScopeId;
  let asks: ScopeId;

  const scopeOn = async (host: SqliteScopeHost, vertical: string): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
    await host.admin.activateScope(staff, t, s);
    return s;
  };

  beforeAll(async () => {
    target.registerModule(askedMod);
    for (const host of [target, callers]) {
      await host.admin.createTenant(staff, { id: t, slug: `hold-${t.slice(-10).toLowerCase()}`, name: 'Hold' });
    }
    await target.admin.grantEntitlement(staff, t, 'asked');
    answers = await scopeOn(target, TARGET);
    asks = await scopeOn(callers, CALLER);
  });

  afterAll(async () => {
    await target.close();
    await callers.close();
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  const brokerOf = (options?: Parameters<typeof createLocalVerticalBroker>[2]) =>
    createLocalVerticalBroker({ [TARGET]: target, [CALLER]: callers }, {}, options);
  const from = () => ({ vertical: CALLER, tenantId: t, scopeId: asks });
  const clientOf = (options?: Parameters<typeof createLocalVerticalBroker>[2]) => brokerOf(options).clientFor(from());
  const rows = async () => (await clientOf().invoke<{ id: string }[]>(TARGET, 'asked/search')).map((r) => r.id);

  it('says which operations the deployment declares a query, and undefined for one it does not bind', () => {
    expect(['asked/search', 'asked/change', 'asked/none'].map((o) => target.servesQuery(o))).toEqual([true, false, undefined]);
  });

  it('off by default: a command runs as before, and the read names it a command', async () => {
    const seen: LocalAppCall[] = [];
    const client = clientOf({ onAppCall: (call) => seen.push(call) });
    const id = ulid();
    await expect(client.invoke(TARGET, 'asked/change', { id })).resolves.toEqual({ changed: true });
    await client.invoke(TARGET, 'asked/search');
    expect(seen).toEqual([
      { caller: CALLER, target: TARGET, operation: 'asked/change', query: false, queued: false },
      { caller: CALLER, target: TARGET, operation: 'asked/search', query: true, queued: false },
    ]);
    expect(await rows()).toContain(id);
  });

  it('on: a command is refused before anything runs, a query answers, and only the platform places a queued call', async () => {
    const seen: LocalAppCall[] = [];
    const broker = brokerOf({ holdToQueries: true, onAppCall: (call) => seen.push(call) });
    const client = broker.clientFor(from());
    const refused = ulid();
    const e = await refusal(client.invoke(TARGET, 'asked/change', { id: refused }));
    expect(errorCodeOf(e)).toBe('forbidden');
    expect((e as Error).message).toBe(peerCommandRefusedMessage('asked/change'));
    expect(await rows()).not.toContain(refused);
    await expect(client.invoke(TARGET, 'asked/search')).resolves.toBeInstanceOf(Array);

    // The app's own client cannot say its call is queued: the claim is dropped, so it is held and read as made.
    const claimed = ulid();
    expect(errorCodeOf(await refusal(client.invoke(TARGET, 'asked/change', { id: claimed }, { queued: true })))).toBe('forbidden');
    expect(await rows()).not.toContain(claimed);

    // The platform placing the call from the caller's queue may write.
    const queued = ulid();
    await expect(broker.placeQueued(from(), TARGET, 'asked/change', { id: queued })).resolves.toEqual({ changed: true });
    expect(await rows()).toContain(queued);
    expect(seen.map((c) => [c.operation, c.query, c.queued])).toEqual([
      ['asked/change', false, false],
      ['asked/search', true, false],
      ['asked/change', false, false],
      ['asked/change', false, true],
    ]);
  });
});
