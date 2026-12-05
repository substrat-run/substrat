/**
 * #3466: a scope served as its own Durable Object behind its listed RPC surface
 * (`defineScopeDO(..., { rpc: 'listed' })`, opt-in). TypeScript's `private` is erased at run time,
 * so the scope class itself answers every internal helper as RPC; the listed object holds only the
 * scope's written surface (`SCOPE_RPC_METHODS`) and the hooks the runtime calls.
 *
 * What it holds: the prototype chain carries exactly that surface, a private helper is not RPC,
 * and everything the object form already did still works through it — one scope class per object
 * on the object's own storage, the host's calls, requests, the alarm and the hibernatable sockets.
 * Every scope is fresh: storage carries across `it`s in this pool.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { DurableObject } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { definePermissions, LIVE_CLOSE, principalId, scopeId, tenantId, type RoleDefinition, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { liveMod } from '@substrat-run/contract-tests';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { defineScopeDO } from '../src/scope-do.js';
import { SCOPE_RPC_METHODS } from '../src/scope-facets.js';
import { OBJECT_RUNTIME_HOOKS } from '../src/scope-object.js';

/** The helpers #3466's finding named: a dump's checked and judged load, and its staging steps. */
const HELPERS = ['checkedLoad', 'judgedLoad', 'loadTables', 'stagePage', 'stageRows', 'stageChanges', 'dropStage'] as const;

const owner = principalId.parse(ulid());
const OWNER_ROLE_KEY = 'owner';
const ROLES: RoleDefinition[] = [{ key: OWNER_ROLE_KEY, permissions: ['live:read', 'live:write'], source: 'vertical' } as RoleDefinition];
const permissions = definePermissions({ modules: [liveMod], roles: ROLES });

const host = new CloudflareScopeHost({ scope: env.LISTED_LIVE_SCOPE, permissions });
host.registerModule(liveMod);

const stub = (s: ScopeId) =>
  env.LISTED_LIVE_SCOPE.get(env.LISTED_LIVE_SCOPE.idFromName(s)) as unknown as DurableObjectStub &
    Record<string, (...args: unknown[]) => Promise<unknown>> & { rewindProbe(): Promise<{ instance: string }> };

async function freshScope(): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  return { t, s };
}

const touch = async (t: TenantId, s: ScopeId, noteId: string) => (await host.getScope(owner, t, s)).invoke('live/touch', { noteId });

async function until<T>(read: () => T, done: (v: T) => boolean, ms = 2_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

interface Watcher {
  readonly messages: string[];
  readonly closes: number[];
  readonly ws: WebSocket;
}

async function watch(t: TenantId, s: ScopeId, expiresAt?: string): Promise<Watcher> {
  const response = await host.liveReads.subscribe({
    tenantId: t,
    scopeId: s,
    principal: owner,
    request: new Request('https://app.test/live', { headers: { upgrade: 'websocket', connection: 'Upgrade' } }),
    ...(expiresAt ? { expiresAt } : {}),
  });
  expect(response.status).toBe(101);
  const ws = response.webSocket!;
  const messages: string[] = [];
  const closes: number[] = [];
  ws.accept();
  ws.addEventListener('message', (event) => messages.push(String((event as MessageEvent).data)));
  ws.addEventListener('close', (event) => closes.push((event as CloseEvent).code));
  return { messages, closes, ws };
}

describe("a scope served as a listed object (rpc: 'listed')", () => {
  it('carries only the listed surface and the runtime hooks, none of the scope class\'s helpers', () => {
    const Listed = defineScopeDO([liveMod], {}, { rpc: 'listed' });
    const names = new Set<string>();
    for (let p = Listed.prototype as object | null; p !== null && p !== DurableObject.prototype && p !== Object.prototype; p = Object.getPrototypeOf(p) as object | null) {
      for (const name of Object.getOwnPropertyNames(p)) if (name !== 'constructor') names.add(name);
    }
    expect([...names].sort()).toEqual([...SCOPE_RPC_METHODS, ...OBJECT_RUNTIME_HOOKS].sort());
    // What the scope class carries and the listed object does not: its helpers and its facet doors.
    const Plain = defineScopeDO([liveMod], {});
    const hidden = Object.getOwnPropertyNames(Plain.prototype).filter((name) => name !== 'constructor' && !names.has(name));
    expect(hidden).toEqual(expect.arrayContaining([...HELPERS, 'supervisedCall', 'liveAdmit', 'liveCatchUp']));
    expect(() => defineScopeDO([liveMod], {}, { rpc: 'all' as 'listed' })).toThrow("defineScopeDO: unknown rpc 'all'");
  });

  it('refuses a private helper as RPC, and serves one scope class per object on its own storage', async () => {
    const { t, s } = await freshScope();
    for (const name of HELPERS) {
      await expect(() => stub(s)[name]!(), name).rejects.toThrow(`The RPC receiver does not implement "${name}"`);
    }
    await touch(t, s, 'n1');
    const { instance } = await stub(s).rewindProbe();
    expect((await stub(s).rewindProbe()).instance).toBe(instance);
    await runInDurableObject(stub(s) as DurableObjectStub, (object, state) => {
      expect(object).toBeInstanceOf(DurableObject);
      // The event the host's call committed is in the object's own storage.
      const rows = state.storage.sql.exec(`SELECT type, entity_id FROM _substrat_outbox WHERE type = 'live.note-touched'`).toArray();
      expect(rows).toEqual([{ type: 'live.note-touched', entity_id: 'n1' }]);
    });
    // A reset constructs the object again, and with it a new scope class over the same rows.
    await runInDurableObject(stub(s) as DurableObjectStub, (_object, state) => state.abort('listed-object test: reset')).catch(() => undefined);
    expect((await stub(s).rewindProbe()).instance).not.toBe(instance);
    await touch(t, s, 'n2');
    await runInDurableObject(stub(s) as DurableObjectStub, (_object, state) => {
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM _substrat_outbox WHERE type = 'live.note-touched'`).one()).toEqual({ n: 2 });
    });
  });

  it("forwards the runtime's hooks: the upgrade, a frame, the ping, the client's close, and the expiry alarm", async () => {
    const { t, s } = await freshScope();
    const reader = await watch(t, s);
    await touch(t, s, 'n1');
    await until(() => reader.messages, (m) => m.some((frame) => frame.includes('"n1"')));
    expect(reader.messages.some((frame) => frame.includes('"n1"'))).toBe(true);

    reader.ws.send('ping');
    expect(await until(() => reader.messages, (m) => m.includes('pong'))).toContain('pong');

    reader.ws.close(4001, 'done');
    expect(await until(() => reader.closes, (c) => c.length > 0)).toEqual([4001]);

    // A subscription whose session ends shortly: the runtime's alarm closes it, through the object.
    const expiring = await watch(t, s, new Date(Date.now() + 200).toISOString());
    expect(await until(() => expiring.closes, (c) => c.length > 0)).toEqual([LIVE_CLOSE.revoked]);
  });
});
