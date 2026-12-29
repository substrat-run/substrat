import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  ulid, webCryptoSecretBox, assertAllowed, requestConnectLink, requestEmail, type OperationHandler, undeclaredOperations,
} from '@substrat-run/kernel';
import {
  SEND_EMAIL_KIND, connectLinkSendRequest, moduleManifest, permissionKey, sendEmailRequest, z, defineEntities, manifestEntities,
  platformActorId, principalId, scopeId, tenantId, type ScopeDump, type ScopeDumpTable,
} from '@substrat-run/contracts';
import { createControlPlaneApi, createPseudonymizer, DEV_ACTOR_HEADER, maskDump, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import type { VerticalClient } from '../src/index.js';

/** A masked export gives a mail's addresses their fakes, at every door that hands one out. */
const PERSON = { name: 'Pat Person', email: 'pat.person@acme.test' };
const SENDER = 'billing@acme.test';
const WRITE = permissionKey.parse('mail:write');
const entities = defineEntities({ mcontact: { table: 'm_contacts', fields: z.object({ id: z.string(), name: z.string(), email: z.string() }) } });

const mail: Parameters<SqliteScopeHost['registerModule']>[0] = {
  manifest: moduleManifest.parse({
    id: '@test/masked-mail', version: '1.0.0', kernelContract: '^0.0.1', permissions: [{ key: WRITE, description: 'write' }],
    events: { emits: [], consumes: [] }, migrations: { journalDir: './m', compatibleFrom: '1.0.0' }, entitlementKey: 'mail',
    ...manifestEntities(entities, {}),
  }),
  migrations: [{ version: '0001', sql: 'CREATE TABLE m_contacts (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL)' }],
  ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
    'mail/queue': (async (ctx) => {
      assertAllowed(await ctx.check(WRITE));
      ctx.sql.exec('INSERT INTO m_contacts (id, name, email) VALUES (?, ?, ?)', [ulid(), PERSON.name, PERSON.email]);
      requestEmail(ctx, { to: PERSON.email, from: SENDER, subject: 'Hi', html: '<p>Hi</p>', text: 'Hi' });
      requestConnectLink(ctx, { provider: 'fortnox', to: PERSON.email, subject: 'Connect', message: 'Please connect' });
      // A payload the app wrote itself, with the addresses in their long form.
      ctx.requestPlatform({ kind: SEND_EMAIL_KIND, payload: { to: `${PERSON.name} <${PERSON.email}>`, from: `"Acme" <${SENDER}>` } });
    }) as OperationHandler<never, unknown>,
  }),
};

const table = (tables: ScopeDumpTable[], name: string) => tables.find((t) => t.name === name)!;
const cells = (t: ScopeDumpTable, column: string) => t.rows.map((r) => r[t.columns.indexOf(column)] as string);
const payloads = (tables: ScopeDumpTable[]) =>
  cells(table(tables, '_substrat_platform_requests'), 'payload').map((p) => JSON.parse(p) as Record<string, string>);

/** The three mails' addresses are the fakes the contact's own row holds, and one fake for the sender. */
function expectFakes(tables: ScopeDumpTable[]): void {
  const contacts = table(tables, 'm_contacts');
  const [name] = cells(contacts, 'name');
  const [email] = cells(contacts, 'email');
  expect(email).not.toBe(PERSON.email);
  const [sent, link, long] = payloads(tables);
  expect(sent!.to).toBe(email);
  expect(link!.to).toBe(email);
  expect(long!.to).toBe(`${name} <${email}>`);
  expect(sent!.from).toMatch(/@example\./);
  expect(long!.from).toMatch(new RegExp(`<${sent!.from!.replaceAll('.', '\\.')}>$`));
  // Still nothing a drain can send.
  expect(sendEmailRequest.safeParse(sent).success).toBe(false);
  expect(connectLinkSendRequest.safeParse(link).success).toBe(false);
  for (const real of [PERSON.email, PERSON.name, SENDER]) expect(JSON.stringify(tables)).not.toContain(real);
}

describe('a masked export and a mail’s addresses', () => {
  const dir = mkdtempSync(join(tmpdir(), 'masked-mail-'));
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());
  const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(9)) });
  host.registerModule(mail);
  const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
  const headers = { [DEV_ACTOR_HEADER]: staff };
  const get = async <T>(path: string, from = api) => {
    const res = await from.request(path, { headers });
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };

  beforeAll(async () => {
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'mail');
    await host.provisionScope(staff, { tenantId: t, scopeId: s });
    await host.admin.activateScope(staff, t, s);
    await host.admin.defineRole(staff, t, { key: 'owner', permissions: [WRITE], source: 'vertical' });
    await host.admin.assignRole(staff, { principalId: owner, roleKey: 'owner', node: { tenantId: t, scopeId: s } });
    await (await host.getScope(owner, t, s)).invoke('mail/queue', {});
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('in an app’s export, while a full one keeps the addresses', async () => {
    expectFakes((await get<ScopeDump>(`/tenants/${t}/scopes/${s}/export`)).tables);
    const full = await get<ScopeDump>(`/tenants/${t}/scopes/${s}/export?full=true`);
    expect(payloads(full.tables).map((p) => p.to)).toEqual([PERSON.email, PERSON.email, `${PERSON.name} <${PERSON.email}>`]);
  });

  it('in a tenant’s export', async () => {
    expectFakes((await get<{ data: ScopeDump[] }>(`/tenants/${t}/export`)).data[0]!.tables);
  });

  it('in the export of a kept copy', async () => {
    const { tables } = await host.admin.exportScope(staff, t, s);
    const holding = {
      keptCopy: async () => ({}),
      exportScope: async () => tables,
      exportScopeStamped: async () => ({ tables, loadStamp: null }),
    } as unknown as VerticalClient;
    const kept = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), resolveVerticalRef: async () => holding });
    expectFakes((await get<ScopeDump>(`/tenants/${t}/scopes/${s}/kept-copy/export?script=kept`, kept)).tables);
  });

  it('goes by the row’s kind: a mail’s `to`, and no `to` anywhere else', async () => {
    const journal = (kind: string, payload: unknown): unknown[] => [kind, JSON.stringify(payload), null, `no ${PERSON.email}`];
    const [out, own] = await maskDump(
      [
        {
          name: '_substrat_platform_requests', ddl: '', columns: ['kind', 'payload', 'result', 'last_error'],
          // Long, and no address in it: faked whole.
          rows: [journal('send-email', { to: `<${'a@'.repeat(16_000)}>` }), journal('queue-move', { to: 'shelf-2' })],
        },
        { name: 'm_moves', ddl: '', columns: ['data'], rows: [[JSON.stringify({ to: 'shelf-2', from: 'shelf-1' })]] },
      ],
      await createPseudonymizer('salt'),
    );
    const [long, moved] = cells(out!, 'payload').map((p) => JSON.parse(p) as Record<string, unknown>);
    expect(long).toEqual({ to: expect.stringMatching(/^[a-z0-9.]+@example\.[a-z]+$/) });
    expect(moved).toEqual({ to: 'shelf-2' });
    expect(cells(own!, 'data')).toEqual(['{"to":"shelf-2","from":"shelf-1"}']);
    expect(JSON.stringify(out)).not.toContain(PERSON.email);
  });
});
