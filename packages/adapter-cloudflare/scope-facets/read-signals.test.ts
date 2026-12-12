/**
 * #4361 row 9 (RFC live-client §9): signals for reads on a scope that runs as a facet. The supervisor
 * holds the sockets and the facet runs the reads. Each reply carries the facet's write mark, and the
 * supervisor runs a pass when it moved. The object's own suite (`test/read-signals.test.ts`) holds
 * what a pass decides; this one holds that the same decisions reach a page through the supervisor.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { LIVE_MODE_HEADER, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid, type ReadTable, type ScopeStub } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const TABLE: ReadTable = { 'facets/count': { paged: false, takesInput: false } };

type Frame = { v: number; watching?: { id: string; live: string }[]; stale?: string[] };

const hostOf = (scope: DurableObjectNamespace) => {
  const host = new CloudflareScopeHost({ scope, permissions });
  for (const m of MODULES) host.registerModule(m);
  return host;
};
const on = hostOf(e.SIGNALS_SCOPE);
const off = hostOf(e.SCOPE);

async function freshScope(host: CloudflareScopeHost): Promise<{ t: TenantId; s: ScopeId; stub: ScopeStub }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  return { t, s, stub: await host.getScope(owner, t, s) };
}

const upgrade = () => new Request('https://app.test/api/reads', { headers: { Upgrade: 'websocket' } });

/** Open a socket and collect what it hears. */
async function open(stub: ScopeStub) {
  const response = (await stub.watchReads!(upgrade(), TABLE)) as Response;
  expect(response.status).toBe(101);
  const ws = response.webSocket!;
  ws.accept();
  const frames: Frame[] = [];
  ws.addEventListener('message', (event) => {
    frames.push(JSON.parse(event.data as string) as Frame);
  });
  /** Wait for a frame `pick` finds something in, and take every frame up to it. */
  const next = async <T>(pick: (frame: Frame) => T | undefined, ms = 2_000): Promise<T> => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const i = frames.findIndex((f) => pick(f) !== undefined);
      if (i >= 0) return pick(frames.splice(0, i + 1)[i]!)!;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`no such frame in ${ms} ms; heard ${JSON.stringify(frames)}`);
  };
  const send = (message: unknown) => ws.send(JSON.stringify({ v: 1, ...(message as object) }));
  return { ws, frames, next, send };
}

const marks = (f: Frame) => (f.watching ? Object.fromEntries(f.watching.map((w) => [w.id, w.live])) : undefined);
const stale = (f: Frame) => f.stale;

describe('signals for reads on a scope that runs as a facet', () => {
  it('polls where the switch is off', async () => {
    const { stub } = await freshScope(off);
    const refused = (await stub.watchReads!(upgrade(), TABLE)) as Response;
    expect([refused.status, refused.headers.get(LIVE_MODE_HEADER)]).toEqual([501, 'poll']);
  });

  it('holds the socket in the supervisor, and signals a write the facet committed but not a read', async () => {
    const { s, stub } = await freshScope(on);
    await stub.invoke('facets/touch', { noteId: 'a' });
    const [asked] = await stub.readTogether!([{ id: 'count', operation: 'facets/count' }]);
    const page = await open(stub);
    page.send({ watch: [{ id: 'count', operation: 'facets/count', have: (asked as { token: string }).token }] });
    expect(await page.next(marks)).toEqual({ count: 'full' });

    // The socket is the supervisor's, with the state the facet decided kept on it.
    const held = await runInDurableObject(e.SIGNALS_SCOPE.get(e.SIGNALS_SCOPE.idFromName(s)) as DurableObjectStub, async (_i, state) =>
      state.getWebSockets('reads').map((ws) => (ws.deserializeAttachment() as { watches: { id: string }[] }).watches.map((w) => w.id)),
    );
    expect(held).toEqual([['count']]);

    // A read changes no answer, and a write the facet committed does: the page is told to ask again.
    await stub.readTogether!([{ id: 'count', operation: 'facets/count' }]);
    await stub.invoke('facets/touch', { noteId: 'b' });
    expect(await page.next(stale)).toEqual(['count']);
    expect(page.frames).toEqual([]);
    page.ws.close();
  });
});
