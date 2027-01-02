import { createControlPlaneApi } from './setup/build-fixtures.js';
/**
 * RFC wire-signing follow-on 4, the fleet walk: `POST /wire-auth/walk` brings every deployed script's
 * key lists, audience and state to what the control plane gives now, a pass at a time. Driven through
 * the real routes: versions are pushed and promoted through the real uploader (`createWfpUploader`,
 * Cloudflare stubbed at `fetch`), and the walk writes through a fake of the script-settings endpoint
 * that holds what each upload sent, plus a secret the platform injected, whose value no output carries.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { LIST_PAGE_MAX, platformActorId, SCOPE_PROMPTS_BINDING, SCOPE_PROMPTS_ENTRYPOINT, scopeId, tenantId, type DeploymentWireAuth, type TenantId } from '@substrat-run/contracts';
import { generateScopeStoreKeyPair, scopeStoreKeyId } from '@substrat-run/contracts/scope-store-envelope';
import { deploymentCredentialDigest } from '@substrat-run/contracts/wire-auth';
import { WIRE_AUDIENCE_VAR, WIRE_ENVELOPE_VERSION, WIRE_PLATFORM_KEYS_VAR, WIRE_ROUTER_KEYS_VAR, WIRE_STATE_VAR } from '@substrat-run/contracts/wire-signing';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import {
  createWfpUploader,
  deploymentRefFor,
  DEV_ACTOR_HEADER,
  stableDeploymentRefFor,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';
import { PLATFORM_ENTRY_MODULE } from '../src/platform-entry.js';
import type { ScriptBinding, WireSettingsApi } from '../src/wire-settings.js';
import type { WireUploadSettings } from '../src/wire-upload.js';
import type { WireWalkPass } from '../src/wire-walk.js';
import { heldManifest } from './held-manifest.js';

const WIRE = /^SUBSTRAT_WIRE_/;
const SECRET_VALUE = 'injected-secret-value-never-echoed';

/** A vertical module whose scope host keeps nonces, as `wireNonceStoreOf` reads one: the claim and its table. */
const KEEPS_NONCES = "export default {}; globalThis[Symbol.for('substrat.scope-sweep-host')] = () => host; const host = { claimWireNonceLocal() {} }; const sql = 'CREATE TABLE _substrat_wire_nonces (nonce TEXT)';";

describe('the fleet walk', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const person = platformActorId.parse(ulid());
  /** Every script the runtime holds, by name: what its last upload sent, then what the walk wrote. */
  let scripts: Map<string, ScriptBinding[]>;
  let calls: { kind: 'read' | 'write'; script: string }[];
  /** Each upload's migrations block, by script, in order: `null` where the upload sent none. */
  let migrationsSent: Map<string, unknown[]>;
  let moduleFetches: string[];
  let routerKeys: string;
  let platformKeys: string;
  let kids: { router: string[]; platform: string[] };
  /** Hooks a test sets to make one script misbehave. */
  let readHook: ((script: string, state: ScriptBinding[]) => ScriptBinding[]) | null;
  let writeHook: ((script: string, next: ScriptBinding[]) => ScriptBinding[] | Promise<ScriptBinding[]>) | null;
  let readFails: Set<string>;
  /** Scripts whose modules, read back, lack the platform's entry: uploaded before it existed. */
  let unwrapped: Set<string>;
  /** Scripts whose entry, read back, is one built to verify version 2 (K-66): its text carries the tag. */
  let versionTwo: Set<string>;
  /** Scripts whose entry also admits the MCP line's caller row (#4159). */
  let mcpLine: Set<string>;
  /** The vertical's own module as a push uploads it: by default one whose scope host keeps no nonces. */
  let workerSource: string;
  /** The pushed manifest declares `substrat.usesModels` (#1054). */
  let declaresModels: boolean;

  beforeEach(async () => {
    workerSource = 'export default {}';
    declaresModels = false;
    dir = mkdtempSync(join(tmpdir(), 'cp-wire-walk-'));
    host = new SqliteScopeHost({ dir });
    scripts = new Map();
    calls = [];
    migrationsSent = new Map();
    moduleFetches = [];
    readHook = null;
    writeHook = null;
    readFails = new Set();
    unwrapped = new Set();
    versionTwo = new Set();
    mcpLine = new Set();
    const [r1, r2, p1, p2] = await Promise.all([1, 2, 3, 4].map(() => generateScopeStoreKeyPair()));
    routerKeys = `${r1!.publicKey},${r2!.publicKey}`;
    platformKeys = `${p1!.publicKey},${p2!.publicKey}`;
    kids = {
      router: [await scopeStoreKeyId(r1!.publicKey), await scopeStoreKeyId(r2!.publicKey)],
      platform: [await scopeStoreKeyId(p1!.publicKey), await scopeStoreKeyId(p2!.publicKey)],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
        if (init?.method === 'PUT' && init.body instanceof FormData) {
          const meta = JSON.parse(await (init.body.get('metadata') as File).text());
          const script = decodeURIComponent(url.split('/scripts/')[1]!.split('/')[0]!);
          // An upload replaces the script's bindings; the platform's secret rides beside them.
          scripts.set(script, [...(meta.bindings ?? []), { type: 'secret_text', name: 'PLATFORM_HELD', text: SECRET_VALUE }]);
          migrationsSent.set(script, [...(migrationsSent.get(script) ?? []), meta.migrations ?? null]);
        }
        return new Response('{}', { status: 200 });
      }),
    );
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The script-settings endpoint over `scripts`: a write replaces the set, keeping the types it names. */
  const settingsApi: WireSettingsApi = {
    async read(script) {
      calls.push({ kind: 'read', script });
      if (readFails.has(script)) throw new Error(`the settings of '${script}' could not be read (500)`);
      let state = scripts.get(script);
      if (!state) throw new Error(`the settings of '${script}' could not be read (404)`);
      if (readHook) scripts.set(script, (state = readHook(script, state)));
      return state.map((b) => ({ ...b }));
    },
    async write(script, body) {
      calls.push({ kind: 'write', script });
      const kept = (scripts.get(script) ?? []).filter((b) => body.keep_bindings.includes(b.type));
      const next = [...body.bindings.map((b) => ({ ...b })), ...kept];
      scripts.set(script, writeHook ? await writeHook(script, next) : next);
    },
  };

  const appWith = (wireUpload: WireUploadSettings | null, over: Partial<Parameters<typeof createControlPlaneApi>[0]> = {}) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async (r) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null),
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' , legacyCredentialNames: { router: 'ROUTER_SECRET', platform: 'PLATFORM_SECRET' } }),
      // A script's modules as the runtime holds them: the platform's entry beside the vertical's own,
      // unless the script was uploaded before the entry existed.
      fetchVerticalModules: async (ref) => {
        moduleFetches.push(ref);
        const kind = 'application/javascript+module';
        const own = { name: 'worker.js', content: new TextEncoder().encode(workerSource), contentType: kind };
        const v2 = 'const tags = ["substrat-wire/1", "substrat-wire/2"]; const STREAM = "substrat-wire-stream/1";';
        const entry = versionTwo.has(ref) ? (mcpLine.has(ref) ? `${v2} const CALLER = ["/api/mcp"];` : v2) : 'export default {}';
        return unwrapped.has(ref) ? [own] : [{ name: PLATFORM_ENTRY_MODULE, content: new TextEncoder().encode(entry), contentType: kind }, own];
      },
      wireSettings: settingsApi,
      ...(wireUpload ? { wireUpload } : {}),
      ...over,
    });
  const fleet = (): WireUploadSettings => ({ routerKeys, platformKeys });
  /** The control plane holding no list: no upload or pass gives any. */
  const off = (): WireUploadSettings => ({});

  const tenantIds = new Map<string, TenantId>();
  const tenantOf = async (slug: string) => {
    const id = tenantId.parse(ulid());
    tenantIds.set(slug, id);
    await host.admin.createTenant(person, { id, slug, name: slug });
    return slug;
  };
  /** A live scope bound to a version, as a preview of it is: what makes that version's script live. */
  const bindTo = async (tenant: TenantId, vertical: string, versionId: string, tag = ulid().toLowerCase()) => {
    const id = scopeId.parse(ulid());
    await host.provisionScope(person, { tenantId: tenant, scopeId: id, vertical, kind: 'preview', slug: previewScopeSlug(vertical, tag) });
    await host.admin.activateScope(person, tenant, id);
    await host.admin.bindScopeVersion(person, tenant, id, versionId);
    return id;
  };
  /** A version pushed, with a scope bound to it unless `unbound`. */
  const push = async (app: ReturnType<typeof createControlPlaneApi>, tenant: string, unbound = false) => {
    const fd = new FormData();
    const manifest = await heldManifest({
      version: `0.1.${ulid().toLowerCase()}`,
      entry: 'worker.js',
      compatibilityDate: '2025-01-01',
      doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
      ...(declaresModels ? { usesModels: true } : {}),
    });
    fd.set('manifest', JSON.stringify(manifest));
    fd.set('tenant', tenant);
    fd.set('worker.js', new Blob([workerSource], { type: 'application/javascript+module' }), 'worker.js');
    const res = await app.request('/verticals/crm/deploy', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: person }, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    const pushed = (await res.json()) as { id: string; verticalSlug: string };
    if (!unbound) await bindTo(tenantIds.get(tenant)!, pushed.verticalSlug, pushed.id);
    return pushed;
  };
  const promote = async (app: ReturnType<typeof createControlPlaneApi>, verticalSlug: string, versionId: string) => {
    const res = await app.request(`/verticals/${encodeURIComponent(verticalSlug)}/channels/prod/promote`, {
      method: 'POST',
      headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' },
      body: JSON.stringify({ versionId }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
  };
  /**
   * A vertical with a served version and a second version pushed but not served (the script a
   * preview of it is routed to): its three scripts, serving first, then the versions' by id.
   */
  const vertical = async (app: ReturnType<typeof createControlPlaneApi>, tenant: string) => {
    const served = await push(app, tenant);
    await promote(app, served.verticalSlug, served.id);
    const preview = await push(app, tenant);
    const slug = served.verticalSlug;
    return {
      slug,
      served: served.id,
      scripts: [stableDeploymentRefFor(slug), deploymentRefFor(slug, served.id), deploymentRefFor(slug, preview.id)],
    };
  };
  const walk = async (app: ReturnType<typeof createControlPlaneApi>, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    app.request('/wire-auth/walk', {
      method: 'POST',
      headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const pass = async (app: ReturnType<typeof createControlPlaneApi>, body: Record<string, unknown>) => {
    const res = await walk(app, body);
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as WireWalkPass;
  };
  /** Every pass from the start of the fleet to its end, `limit` scripts at a time. */
  const walkAll = async (app: ReturnType<typeof createControlPlaneApi>, body: Record<string, unknown>) => {
    const passes: WireWalkPass[] = [];
    let cursor: string | null = null;
    do {
      const p = await pass(app, { ...body, ...(cursor ? { cursor } : {}) });
      passes.push(p);
      cursor = p.next;
    } while (cursor !== null && passes.length < 50);
    return passes.flatMap((p) => p.scripts);
  };
  const wireOf = (script: string) =>
    Object.fromEntries((scripts.get(script) ?? []).filter((b) => WIRE.test(b.name)).map((b) => [b.name, b['text']]));
  const recordsOf = async (verticalSlug: string) =>
    Object.fromEntries(
      (await host.admin.listWireAuth!(person, { reach: { fleet: true }, limit: LIST_PAGE_MAX, verticalSlug })).map((r) => [r.deploymentRef, r] as [string, DeploymentWireAuth]),
    );
  const failuresOf = async (vertical: string) => {
    await new Promise((r) => setTimeout(r, 20));
    return (await host.admin.listOpsFailures(person, { vertical })).filter((f) => f.operation === 'wire-walk');
  };
  const walkRows = async () => host.admin.auditLog(person, { action: 'walkWireAuth' });

  it('in an environment whose control plane holds no list, a pass makes no call to the runtime, dry or applied', async () => {
    const plain = appWith(null);
    const a = await vertical(plain, await tenantOf('walk-never-a'));
    const b = await vertical(plain, await tenantOf('walk-never-b'));
    const before = new Map([...scripts].map(([k, v]) => [k, JSON.stringify(v)]));
    // The promotes read their versions' modules back; the walk is what is counted from here.
    moduleFetches.length = 0;
    for (const settings of [null, off(), { routerKeys: ' ', platformKeys: '' }]) {
      for (const apply of [false, true]) {
        const walked = await walkAll(appWith(settings), { apply, limit: 2 });
        expect(walked.map((s) => s.deploymentRef).sort()).toEqual([...a.scripts, ...b.scripts].sort());
        expect(new Set(walked.map((s) => s.action)), JSON.stringify(settings)).toEqual(new Set(['current']));
      }
    }
    expect(calls).toEqual([]);
    expect(moduleFetches).toEqual([]);
    expect(new Map([...scripts].map(([k, v]) => [k, JSON.stringify(v)]))).toEqual(before);
    // Each pass is audited, dry or applied.
    expect((await walkRows()).length).toBeGreaterThanOrEqual(6);
  });

  it('walks every serving script and every version script a scope is bound to, in order, a pass at a time', async () => {
    const app = appWith(off());
    const a = await vertical(app, await tenantOf('walk-order-a'));
    const b = await vertical(app, await tenantOf('walk-order-b'));
    const passes: WireWalkPass[] = [];
    let cursor: string | null = null;
    do {
      const p = await pass(app, { limit: 1, ...(cursor ? { cursor } : {}) });
      passes.push(p);
      expect(p.from).toBe(cursor);
      cursor = p.next;
    } while (cursor !== null);
    const walked = passes.flatMap((p) => p.scripts.map((s) => [s.deploymentRef, s.kind]));
    // Verticals by slug; each one's serving script, then the others by name. Every script once.
    const [first, second] = [a, b].sort((x, y) => x.slug.localeCompare(y.slug));
    const expected = [first!, second!].flatMap((v) => [
      [v.scripts[0], 'serving'],
      [v.scripts[1], 'version'],
      [v.scripts[2], 'version'],
    ]);
    expect(walked).toEqual(expected);
    // One script a pass, and the pass that walks the fleet's last script already answers `null`.
    expect(passes.map((p) => p.scripts.length)).toEqual(expected.map(() => 1));
    expect(passes.at(-1)!.next).toBeNull();
    // A pass whose limit is the fleet's size is the whole walk.
    const whole = await pass(app, { limit: expected.length });
    expect([whole.scripts.length, whole.next]).toEqual([expected.length, null]);
  });

  it('a dry run reports what would change and only reads; applied, it brings each script current and records it', async () => {
    const tenant = await tenantOf('walk-fleet');
    const v = await vertical(appWith(off()), tenant);
    for (const s of v.scripts) expect(wireOf(s), s).toEqual({});

    const dry = await walkAll(appWith(fleet()), { limit: 10 });
    expect(dry.map((s) => [s.deploymentRef, s.action])).toEqual(v.scripts.map((s) => [s, 'would-change']));
    expect(dry[0]!.changes).toEqual([WIRE_ROUTER_KEYS_VAR, WIRE_PLATFORM_KEYS_VAR, WIRE_AUDIENCE_VAR, WIRE_STATE_VAR]);
    expect(calls.every((c) => c.kind === 'read')).toBe(true);
    for (const s of v.scripts) expect(wireOf(s), s).toEqual({});
    expect(Object.values(await recordsOf(v.slug)).map((r) => r.record.state)).toEqual(['legacy-only', 'legacy-only', 'legacy-only']);

    calls.length = 0;
    const applied = await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    expect(applied.map((s) => [s.deploymentRef, s.action])).toEqual(v.scripts.map((s) => [s, 'updated']));
    const records = await recordsOf(v.slug);
    for (const s of v.scripts) {
      expect(wireOf(s), s).toEqual({ [WIRE_ROUTER_KEYS_VAR]: routerKeys, [WIRE_PLATFORM_KEYS_VAR]: platformKeys, [WIRE_AUDIENCE_VAR]: s, [WIRE_STATE_VAR]: 'dual' });
      // The up-calls the upload read are carried: a walk changes no code.
      expect(records[s]?.record, s).toEqual({ envelope: WIRE_ENVELOPE_VERSION, streamMarker: 1, mcpLineCaller: 1, entrySkipped: null, state: 'dual', audience: s, routerKids: kids.router, platformKids: kids.platform, withheld: null, upCalls: [] });
      // Every other binding as the upload sent it, the secret kept.
      expect((scripts.get(s) ?? []).filter((b) => !WIRE.test(b.name)).map((b) => b.name).sort(), s).toEqual(
        expect.arrayContaining(['PLATFORM_HELD', 'SCOPE', 'SUBSTRAT_VERSION_ID']),
      );
    }
    // Each script's record wrote its own admin row; the pass wrote its own.
    const recordRows = (await host.admin.auditLog(person, { action: 'recordWireAuth' })).filter((r) => r.vertical === v.slug && r.actor === person);
    expect(recordRows.length).toBeGreaterThanOrEqual(3);
    const [latest] = (await walkRows()).slice(-1);
    expect(latest?.after).toMatchObject({ apply: true, walked: 3, updated: v.scripts, held: [], released: [], failed: [] });

    // Current now: the next pass reads nothing at all.
    calls.length = 0;
    expect((await walkAll(appWith(fleet()), { apply: true, limit: 10 })).map((s) => s.action)).toEqual(['current', 'current', 'current']);
    expect(calls).toEqual([]);

    // A key withdrawn (both lists deleted) reaches every script, the version scripts included.
    const back = await walkAll(appWith(off()), { apply: true, limit: 10 });
    expect(back.map((s) => s.action)).toEqual(['updated', 'updated', 'updated']);
    for (const s of v.scripts) expect(wireOf(s), s).toEqual({});
    expect(Object.values(await recordsOf(v.slug)).map((r) => r.record.withheld)).toEqual(['unconfigured', 'unconfigured', 'unconfigured']);

    // No output carries the secret's value: not a pass, not a record, not the admin log.
    expect(JSON.stringify([dry, applied, back, await walkRows(), records])).not.toContain(SECRET_VALUE);
  });

  it('one script’s failure is that script’s: recorded, and the pass goes on to the rest', async () => {
    const tenant = await tenantOf('walk-fail');
    const v = await vertical(appWith(off()), tenant);
    readFails.add(v.scripts[1]!);
    const walked = await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    expect(walked.map((s) => [s.deploymentRef, s.action, s.reason])).toEqual([
      [v.scripts[0], 'updated', undefined],
      [v.scripts[1], 'failed', 'settings'],
      [v.scripts[2], 'updated', undefined],
    ]);
    const failures = await failuresOf(v.slug);
    expect(failures.map((f) => f.stage)).toEqual(['settings']);
    expect(failures[0]!.message).toContain(v.scripts[1]!);
    // Not held: a read that failed changed nothing, and the next pass tries it again.
    readFails.clear();
    expect((await walkAll(appWith(fleet()), { apply: true, limit: 10 })).map((s) => s.action)).toEqual(['current', 'updated', 'current']);
  });

  it('carries a script’s per-deployment values, and never withdraws the lists of a script holding them (#3374 (c), Q10)', async () => {
    const v = await vertical(appWith(fleet()), await tenantOf('walk-per-deployment'));
    const held = v.scripts[1]!;
    const values = { routerDigest: 'a'.repeat(64), platformDigest: 'b'.repeat(64) };
    const before = (await recordsOf(v.slug))[held]!;
    // The serving script as an app uploaded before the values were given: on the shared ones.
    const { perDeployment: _own, ...shared } = (await recordsOf(v.slug))[v.scripts[0]!]!.record;
    await host.admin.recordWireAuth!(person, { ...(await recordsOf(v.slug))[v.scripts[0]!]!, record: shared, recordedAt: new Date().toISOString() });
    // A script and its record one list behind, so the walk has something to write.
    await host.admin.recordWireAuth!(person, {
      deploymentRef: held, verticalSlug: v.slug, versionId: before.versionId,
      record: { ...before.record, routerKids: before.record.routerKids.slice(0, 1), perDeployment: values }, recordedAt: new Date().toISOString(),
    });
    scripts.set(held, (scripts.get(held) ?? []).filter((b) => b.name !== WIRE_ROUTER_KEYS_VAR));
    expect((await walkAll(appWith(fleet()), { apply: true, limit: 10 })).find((s) => s.deploymentRef === held)?.action).toBe('updated');
    expect((await recordsOf(v.slug))[held]?.record).toMatchObject({ routerKids: kids.router, perDeployment: values });

    const back = await walkAll(appWith(off()), { apply: true, limit: 10 });
    expect(back.map((s) => [s.action, s.reason])).toEqual([['updated', undefined], ['failed', 'per-deployment'], ['failed', 'per-deployment']]);
    expect(wireOf(held)[WIRE_STATE_VAR]).toBe('dual');
    expect((await recordsOf(v.slug))[held]?.record).toMatchObject({ withheld: null, perDeployment: values });
  });

  it('the staff re-wrap: a dry run names a never-rebuilt serving script; applied, it is re-served with values of its own (#3374 (c), Q10)', async () => {
    workerSource = KEEPS_NONCES;
    // The version declares the model runtime, which its push does not bind on its own script (#1054).
    declaresModels = true;
    const shared = { ROUTER_SECRET: 'shared-router-value', PLATFORM_SECRET: 'shared-platform-value' };
    const deployVertical = createWfpUploader({
      accountId: 'acct', namespace: 'ns', apiToken: 'tok', injectSecrets: shared, bindAi: true,
      legacyCredentialNames: { router: 'ROUTER_SECRET', platform: 'PLATFORM_SECRET' },
    });
    const app = (on: boolean) => appWith(fleet(), { deployVertical, ...(on ? { versionRewrap: 'on' as const } : {}) });
    const v = await vertical(app(false), await tenantOf('rewrap'));
    const [serving, , version] = v.scripts as [string, string, string];
    // Pushed now, its bundle makes no up-call and every script is given values of its own; a version never
    // rebuilt has a record that says it does, on the shared values. Row 11 step 1b: so does the not-served
    // version's own script, which its preview scope runs on. The served version's own script says no up-call.
    for (const script of v.scripts) {
      const { perDeployment: _own, ...before } = (await recordsOf(v.slug))[script]!.record;
      const upCalls = script === v.scripts[1] ? {} : { upCalls: ['email-relay' as const] };
      await host.admin.recordWireAuth!(person, { ...(await recordsOf(v.slug))[script]!, record: { ...before, ...upCalls }, recordedAt: new Date().toISOString() });
    }
    const rewrap = async (on: boolean, body: object) => {
      const res = await app(on).request(`/verticals/${encodeURIComponent(v.slug)}/rewrap`, {
        method: 'POST', headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as { scripts: { deploymentRef: string; action: string }[] } };
    };

    const dry = await rewrap(false, {});
    // The served version's own script is live too (its preview scope), but its record says it makes no up-call.
    expect(dry.body.scripts).toEqual([
      { deploymentRef: serving, versionId: v.served, action: 'would-rewrap' },
      { deploymentRef: v.scripts[1], versionId: v.served, versionScript: true, action: 'not-needed' },
      { deploymentRef: version, versionId: expect.any(String), versionScript: true, action: 'would-rewrap' },
    ]);
    expect((await rewrap(false, { apply: true })).status).toBe(501);
    const servedVersion = (await host.admin.getVersion(person, dry.body.scripts[2]!.versionId as string, v.slug))!;
    const bindingNames = (script: string) => (scripts.get(script) ?? []).map((b) => `${b.type}:${b.name}`).sort();
    const versionBindingsBefore = bindingNames(version);
    expect(versionBindingsBefore).not.toContain('ai:AI');
    const servingBefore = await host.admin.verticalServing(person, v.slug);
    const applied = await rewrap(true, { apply: true });
    expect(applied.body.scripts.map((s) => [s.deploymentRef, s.action]), JSON.stringify(applied.body)).toEqual([
      [serving, 'rewrapped'],
      [v.scripts[1], 'not-needed'],
      [version, 'rewrapped'],
    ]);

    const secretOf = (script: string) => (name: string) => (scripts.get(script) ?? []).find((b) => b.type === 'secret_text' && b.name === name)?.['text'] as string;
    const secret = secretOf(serving);
    // Values of its own where the shared ones were: minted, and one per credential.
    expect([secret('ROUTER_SECRET'), secret('PLATFORM_SECRET')]).toEqual([expect.stringMatching(/^[\w-]{43}$/), expect.stringMatching(/^[\w-]{43}$/)]);
    expect(secret('ROUTER_SECRET')).not.toBe(secret('PLATFORM_SECRET'));
    expect((await recordsOf(v.slug))[serving]?.record.perDeployment).toEqual({
      routerDigest: await deploymentCredentialDigest(secret('ROUTER_SECRET')),
      platformDigest: await deploymentCredentialDigest(secret('PLATFORM_SECRET')),
    });
    // Row 11 step 1b: the version's own script, uploaded again onto itself: values of its own, not the
    // serving script's, no migration (its class set is its push's), and nothing about the version or
    // the serving moved.
    const versionSecret = secretOf(version);
    expect(new Set([secret('ROUTER_SECRET'), secret('PLATFORM_SECRET'), versionSecret('ROUTER_SECRET'), versionSecret('PLATFORM_SECRET')]).size).toBe(4);
    expect((await recordsOf(v.slug))[version]?.record.perDeployment).toEqual({
      routerDigest: await deploymentCredentialDigest(versionSecret('ROUTER_SECRET')),
      platformDigest: await deploymentCredentialDigest(versionSecret('PLATFORM_SECRET')),
    });
    expect(migrationsSent.get(version)).toEqual([{ new_tag: 'v1', new_sqlite_classes: ['ScopeDO'] }, null]);
    // The same bindings its push gave it, values aside: no model runtime its push never bound.
    expect(bindingNames(version)).toEqual(versionBindingsBefore);
    expect(await host.admin.getVersion(person, servedVersion.id, v.slug)).toEqual(servedVersion);
    expect(await host.admin.verticalServing(person, v.slug)).toMatchObject({ ref: servingBefore!.ref, versionId: servingBefore!.versionId });
    // Done once: the next dry run says so. The values reach no answer and no admin row.
    expect((await rewrap(false, {})).body.scripts.map((s) => s.action)).toEqual(['already', 'not-needed', 'already']);
    expect(JSON.stringify([dry, applied, await host.admin.auditLog(person)])).not.toContain(secret('PLATFORM_SECRET'));
    expect(JSON.stringify([dry, applied, await host.admin.auditLog(person)])).not.toContain(versionSecret('PLATFORM_SECRET'));
  });

  it('the version script re-upload: a person’s act, a dry run by default; applied, a live version script gets its push’s bindings back, the door’s props included, and values of its own', async () => {
    const shared = { ROUTER_SECRET: 'shared-router-value', PLATFORM_SECRET: 'shared-platform-value' };
    const deployVertical = createWfpUploader({
      accountId: 'acct', namespace: 'ns', apiToken: 'tok', injectSecrets: shared,
      legacyCredentialNames: { router: 'ROUTER_SECRET', platform: 'PLATFORM_SECRET' },
      scopePrompts: { service: 'substrat-control-plane' },
    });
    const app = appWith(fleet(), { deployVertical });
    const v = await vertical(app, await tenantOf('reupload'));
    const [serving, servedOwn, version] = v.scripts as [string, string, string];
    const door = (script: string) => (scripts.get(script) ?? []).find((b) => b.name === SCOPE_PROMPTS_BINDING);
    const pushed = structuredClone(scripts.get(version)!);
    expect(door(version)).toMatchObject({ type: 'service', entrypoint: SCOPE_PROMPTS_ENTRYPOINT, props: { app: v.slug } });
    // A settings write sent the door back without its props, as the walk before #4792 did.
    scripts.set(version, pushed.map((b) => (b.name === SCOPE_PROMPTS_BINDING ? Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'props')) : b) as ScriptBinding));
    const before = { version: await host.admin.getVersion(person, (await recordsOf(v.slug))[version]!.versionId!, v.slug), serving: await host.admin.verticalServing(person, v.slug) };
    const reupload = async (body: object, headers: Record<string, string> = { [DEV_ACTOR_HEADER]: person }) => {
      const res = await app.request(`/verticals/${encodeURIComponent(v.slug)}/version-scripts/reupload`, {
        method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as { apply: boolean; scripts: { deploymentRef: string; action: string }[]; detail?: string } };
    };
    const uploads = () => [...migrationsSent.values()].flat().length;
    const uploaded = uploads();
    const rows = (await host.admin.auditLog(person, { action: 'recordWireAuth' })).length;

    // A dry run names both live version scripts and uploads nothing.
    const dry = await reupload({});
    expect(dry.body).toEqual({ apply: false, scripts: [
      { deploymentRef: servedOwn, versionId: v.served, action: 'would-reupload' },
      { deploymentRef: version, versionId: before.version!.id, action: 'would-reupload' },
    ] });
    expect(uploads()).toBe(uploaded);
    expect(door(version)).not.toHaveProperty('props');
    // A serving script, or a name that is not the app's, is refused before anything is uploaded.
    for (const name of [serving, 'another-app-script']) {
      const r = await reupload({ apply: true, scripts: [name] });
      expect(r.status).toBe(422);
      expect(r.body.detail).toContain(name);
    }
    // An actor that is not a staff person's sign-in (a service token) is refused.
    expect((await reupload({ apply: true }, { [DEV_ACTOR_HEADER]: platformActorId.parse(ulid()) })).status).toBe(403);
    expect(uploads()).toBe(uploaded);

    const applied = await reupload({ apply: true });
    expect(applied.body.scripts.map((s) => [s.deploymentRef, s.action]), JSON.stringify(applied.body)).toEqual([[servedOwn, 'reuploaded'], [version, 'reuploaded']]);
    // Its push's bindings again, binding for binding, the door's props back; only its own values are new.
    const key = (b: ScriptBinding) => JSON.stringify(Object.entries(b.type === 'secret_text' ? { ...b, text: '' } : b).sort(([a], [b2]) => a.localeCompare(b2)));
    expect(new Set(scripts.get(version)!.map(key))).toEqual(new Set(pushed.map(key)));
    expect(door(version)).toMatchObject({ entrypoint: SCOPE_PROMPTS_ENTRYPOINT, props: { app: v.slug } });
    const secret = (name: string) => scripts.get(version)!.find((b) => b.type === 'secret_text' && b.name === name)?.['text'];
    expect((await recordsOf(v.slug))[version]?.record.perDeployment).toMatchObject({ platformDigest: await deploymentCredentialDigest(secret('PLATFORM_SECRET') as string) });
    // In place: no migration, the version and the serving unmoved, and the record's row under the person.
    expect(migrationsSent.get(version)!.at(-1)).toBeNull();
    expect(await host.admin.getVersion(person, before.version!.id, v.slug)).toEqual(before.version);
    expect(await host.admin.verticalServing(person, v.slug)).toMatchObject({ ref: before.serving!.ref, versionId: before.serving!.versionId });
    const audited = await host.admin.auditLog(person, { action: 'recordWireAuth' });
    // Each script's two rows: the digests named before its upload, and the record after it.
    expect(audited.length).toBe(rows + 4);
    expect(JSON.stringify(audited)).not.toContain(secret('PLATFORM_SECRET') as string);
  });

  it('the version script re-upload, on a bundle that keeps nonces: each script is given values of its own again, as its push would be, a script holding its own included', async () => {
    workerSource = KEEPS_NONCES;
    const shared = { ROUTER_SECRET: 'shared-router-value', PLATFORM_SECRET: 'shared-platform-value' };
    const deployVertical = createWfpUploader({
      accountId: 'acct', namespace: 'ns', apiToken: 'tok', injectSecrets: shared,
      legacyCredentialNames: { router: 'ROUTER_SECRET', platform: 'PLATFORM_SECRET' },
      scopePrompts: { service: 'substrat-control-plane' },
    });
    const v = await vertical(appWith(fleet(), { deployVertical }), await tenantOf('reupload-own'));
    const [, servedOwn, version] = v.scripts as [string, string, string];
    // The served version's own script holds values of its own (its push's, under the withdrawal).
    const held = (await recordsOf(v.slug))[servedOwn]!;
    const perDeployment = { routerDigest: await deploymentCredentialDigest('own-router'), platformDigest: await deploymentCredentialDigest('own-platform') };
    await host.admin.recordWireAuth!(person, { ...held, record: { ...held.record, perDeployment }, recordedAt: new Date().toISOString() });
    // A settings write took the door's props off the other.
    scripts.set(version, scripts.get(version)!.map((b) => (b.name === SCOPE_PROMPTS_BINDING ? Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'props')) : b) as ScriptBinding));
    const app = appWith(fleet(), { deployVertical });
    const reupload = async (body: object, plane = app) => {
      const res = await plane.request(`/verticals/${encodeURIComponent(v.slug)}/version-scripts/reupload`, {
        method: 'POST', headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      return (await res.json()) as { scripts: { deploymentRef: string; action: string }[] };
    };
    // The answer no longer says `ownValues`: every upload that can hold them is given them.
    expect((await reupload({})).scripts).toEqual([
      { deploymentRef: servedOwn, versionId: v.served, action: 'would-reupload' },
      { deploymentRef: version, versionId: expect.any(String), action: 'would-reupload' },
    ]);
    // Where the script could not hold new values (the control plane holding no list), it is not given the shared ones.
    const bindingsBefore = structuredClone(scripts.get(servedOwn));
    const unheld = await reupload({ apply: true, scripts: [servedOwn] }, appWith(off(), { deployVertical }));
    expect(unheld.scripts).toEqual([expect.objectContaining({ deploymentRef: servedOwn, action: 'failed', reason: expect.stringContaining('cannot hold values of its own') })]);
    expect(scripts.get(servedOwn)).toEqual(bindingsBefore);
    expect((await recordsOf(v.slug))[servedOwn]!.record.perDeployment).toEqual(perDeployment);
    const applied = await reupload({ apply: true });
    expect(applied.scripts.map((s) => [s.deploymentRef, s.action]), JSON.stringify(applied)).toEqual([[servedOwn, 'reuploaded'], [version, 'reuploaded']]);
    const records = await recordsOf(v.slug);
    expect(records[servedOwn]!.record.perDeployment).toMatchObject({ routerDigest: expect.any(String) });
    expect(records[servedOwn]!.record.perDeployment).not.toEqual(perDeployment);
    expect(records[version]!.record.perDeployment).toMatchObject({ routerDigest: expect.any(String) });
    for (const script of [servedOwn, version]) {
      expect((scripts.get(script) ?? []).find((b) => b.name === SCOPE_PROMPTS_BINDING)).toMatchObject({ props: { app: v.slug } });
      const values = (scripts.get(script) ?? []).filter((b) => b.type === 'secret_text').map((b) => b['text']);
      expect(values).not.toContain(shared.ROUTER_SECRET);
      expect(values).not.toContain(shared.PLATFORM_SECRET);
    }
  });

  it('every script that can hold values of its own, its version’s own included, holds them; one that cannot keeps the shared ones and says why, once (K-58 step 7, W6; row 11 step 1)', async () => {
    workerSource = KEEPS_NONCES;
    const shared = { ROUTER_SECRET: 'shared-router-value', PLATFORM_SECRET: 'shared-platform-value' };
    const deployVertical = createWfpUploader({
      accountId: 'acct', namespace: 'ns', apiToken: 'tok', injectSecrets: shared,
      legacyCredentialNames: { router: 'ROUTER_SECRET', platform: 'PLATFORM_SECRET' },
    });
    const secret = (script: string, name: string) => (scripts.get(script) ?? []).find((b) => b.type === 'secret_text' && b.name === name)?.['text'] as string;
    const unlisted = appWith(off(), { deployVertical });
    const served = async (tenant: string, fresh = true, app = appWith(fleet(), { deployVertical })) => {
      const pushed = await push(app, fresh ? await tenantOf(tenant) : tenant);
      await promote(app, pushed.verticalSlug, pushed.id);
      return { slug: pushed.verticalSlug, serving: stableDeploymentRefFor(pushed.verticalSlug), version: deploymentRefFor(pushed.verticalSlug, pushed.id) };
    };
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kept = (script: string) =>
      warned.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('wire-own-values-kept-shared') && (JSON.parse(line) as { deploymentRef: string }).deploymentRef === script);

    const named = await served('withdraw-named');
    const own = [secret(named.serving, 'ROUTER_SECRET'), secret(named.serving, 'PLATFORM_SECRET')];
    expect(own).toEqual([expect.stringMatching(/^[\w-]{43}$/), expect.stringMatching(/^[\w-]{43}$/)]);
    expect((await recordsOf(named.slug))[named.serving]?.record.perDeployment).toEqual({
      routerDigest: await deploymentCredentialDigest(own[0]!),
      platformDigest: await deploymentCredentialDigest(own[1]!),
    });
    // Row 11 step 1: the version's own script, uploaded at its push, holds values of its own too, and
    // not the serving script's: no value is held by two scripts.
    const version = [secret(named.version, 'ROUTER_SECRET'), secret(named.version, 'PLATFORM_SECRET')];
    expect(version).toEqual([expect.stringMatching(/^[\w-]{43}$/), expect.stringMatching(/^[\w-]{43}$/)]);
    expect(new Set([...own, ...version]).size).toBe(4);
    expect((await recordsOf(named.slug))[named.version]?.record.perDeployment).toEqual({
      routerDigest: await deploymentCredentialDigest(version[0]!),
      platformDigest: await deploymentCredentialDigest(version[1]!),
    });
    expect([...kept(named.serving), ...kept(named.version)]).toEqual([]);

    // A bundle that keeps no nonces holds them too: the entry hands on what it proved but for the nonce.
    workerSource = 'export default {}';
    const nonceless = await served('withdraw-nonceless');
    expect((await recordsOf(nonceless.slug))[nonceless.serving]?.record).toMatchObject({ perDeployment: { platformDigest: expect.any(String) } });
    expect(kept(nonceless.serving)).toEqual([]);

    // A control plane holding no list: a script given none could verify nothing, so it keeps the shared
    // values, and says so once.
    const storeless = await served('withdraw-unlisted', true, unlisted);
    for (const script of [storeless.serving, storeless.version]) {
      expect([secret(script, 'ROUTER_SECRET'), secret(script, 'PLATFORM_SECRET')]).toEqual([shared.ROUTER_SECRET, shared.PLATFORM_SECRET]);
      expect((await recordsOf(storeless.slug))[script]?.record.perDeployment).toBeUndefined();
    }
    expect(JSON.parse(kept(storeless.version)[0]!)).toMatchObject({ vertical: storeless.slug, deploymentRef: storeless.version, reasons: [expect.stringContaining('no key lists')] });
    // Pushed and promoted again for the same reason: no second line for the serving script.
    expect(kept(storeless.serving)).toHaveLength(1);
    await served('withdraw-unlisted', false, unlisted);
    expect(kept(storeless.serving)).toHaveLength(1);
    // One that held values of its own and is pushed again there gets the shared ones back.
    const renamed = await served('withdraw-named', false, unlisted);
    expect(renamed.serving).toBe(named.serving);
    expect([secret(named.serving, 'ROUTER_SECRET'), secret(named.serving, 'PLATFORM_SECRET')]).toEqual([shared.ROUTER_SECRET, shared.PLATFORM_SECRET]);
    const after = (await recordsOf(named.slug))[named.serving]?.record;
    expect(after?.perDeployment).toBeUndefined();
    // A script that held values of its own and is given the shared ones back says so apart from one that never qualified.
    expect(kept(named.serving)).toHaveLength(1);
    expect((JSON.parse(kept(named.serving)[0]!) as { reasons: string[] }).reasons[0]).toMatch(/^own-values-given-back: /);
    warned.mockRestore();
    expect(JSON.stringify(await host.admin.auditLog(person))).not.toContain(own[1]!);
  });

  it('names the digests of the values an upload gives before the upload: a lost write after it, then a walk, leaves its own value accepted; a write that fails before refuses with nothing sent; a failed upload puts the record back (K-58 step 7)', async () => {
    workerSource = KEEPS_NONCES;
    const inner = createWfpUploader({
      accountId: 'acct', namespace: 'ns', apiToken: 'tok', injectSecrets: { ROUTER_SECRET: 'shared-router-value', PLATFORM_SECRET: 'shared-platform-value' },
      legacyCredentialNames: { router: 'ROUTER_SECRET', platform: 'PLATFORM_SECRET' },
    });
    let uploadFails: string | null = null;
    const uploaded: string[] = [];
    const deployVertical: typeof inner = async (ref, ...rest) => {
      if (ref === uploadFails) throw new Error('upload failed');
      const out = await inner(ref, ...rest);
      uploaded.push(ref);
      return out;
    };
    const app = appWith(fleet(), { deployVertical });
    const secret = (script: string) => (scripts.get(script) ?? []).find((b) => b.type === 'secret_text' && b.name === 'PLATFORM_SECRET')?.['text'] as string;
    const tenant = await tenantOf('named-before');
    const first = await push(app, tenant);
    await promote(app, first.verticalSlug, first.id);
    const slug = first.verticalSlug;
    const serving = stableDeploymentRefFor(slug);
    const digestOn = async (script: string) => (await recordsOf(slug))[script]?.record.perDeployment?.platformDigest;
    expect(await digestOn(serving)).toBe(await deploymentCredentialDigest(secret(serving)));

    // The write after the upload is lost (the one before it is not): the record already names the new
    // values, and a walk, which rebuilds nothing over a record, keeps naming them.
    const record = host.admin.recordWireAuth!.bind(host.admin);
    const writes = vi.spyOn(host.admin, 'recordWireAuth').mockImplementation(async (actor, input) => {
      if (input.deploymentRef === serving && uploaded.includes(serving)) throw new Error('write lost');
      return record(actor, input);
    });
    uploaded.length = 0;
    const second = await push(app, tenant);
    await promote(app, slug, second.id);
    expect(uploaded).toContain(serving);
    expect(await digestOn(serving)).toBe(await deploymentCredentialDigest(secret(serving)));
    writes.mockRestore();
    await walkAll(app, { apply: true, limit: 10 });
    expect(await digestOn(serving)).toBe(await deploymentCredentialDigest(secret(serving)));

    // A write before the upload that fails: refused with nothing sent, the script and its record as they were.
    const held = secret(serving);
    const heldDigest = await digestOn(serving);
    const refusing = vi.spyOn(host.admin, 'recordWireAuth').mockImplementation(async (actor, input) => {
      if (input.deploymentRef === serving) throw new Error('write refused');
      return record(actor, input);
    });
    const third = await push(app, tenant);
    uploaded.length = 0;
    const refused = await app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST', headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' }, body: JSON.stringify({ versionId: third.id }),
    });
    expect(refused.status).toBeGreaterThanOrEqual(500);
    expect(await refused.text()).toContain('could not be written with the values this upload gives it');
    expect(uploaded).not.toContain(serving);
    refusing.mockRestore();
    expect([secret(serving), await digestOn(serving)]).toEqual([held, heldDigest]);

    // An upload that fails after the record named its values: the record is put back, so the script still
    // running keeps its own value accepted.
    uploadFails = serving;
    const failed = await app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST', headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' }, body: JSON.stringify({ versionId: third.id }),
    });
    expect(failed.status).toBeGreaterThanOrEqual(500);
    uploadFails = null;
    expect([secret(serving), await digestOn(serving)]).toEqual([held, heldDigest]);
  });

  it('a read after the update that differs holds the script, by binding name, until a person releases it', async () => {
    const tenant = await tenantOf('walk-verify');
    const v = await vertical(appWith(off()), tenant);
    const odd = v.scripts[2]!;
    // The runtime drops the script's own binding on the write.
    writeHook = (script, next) => (script === odd ? next.filter((b) => b.name !== 'SCOPE') : next);
    const walked = await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    expect(walked.find((s) => s.deploymentRef === odd)).toMatchObject({ action: 'failed', reason: 'verify', bindings: ['SCOPE'], held: true });
    expect((await recordsOf(v.slug))[odd]?.record.walkHold).toMatchObject({ reason: 'verify', bindings: ['SCOPE'] });
    const [failure] = await failuresOf(v.slug);
    expect(failure).toMatchObject({ stage: 'verify' });
    expect(failure!.message).toContain(odd);
    expect(failure!.message).toContain('SCOPE');
    expect(failure!.message).not.toContain(SECRET_VALUE);
    expect(failure!.message).not.toContain(routerKeys);

    // Held: later passes leave it alone, without a single call for it, even when the settings change.
    writeHook = null;
    calls.length = 0;
    const later = await walkAll(appWith(off()), { apply: true, limit: 10 });
    expect(later.find((s) => s.deploymentRef === odd)?.action).toBe('held');
    expect(calls.filter((c) => c.script === odd)).toEqual([]);

    // A person names it: released for that pass, brought current, and its fresh record holds no more.
    scripts.set(odd, [...(scripts.get(odd) ?? []), { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }]);
    const released = await walkAll(appWith(off()), { apply: true, limit: 10, release: [odd] });
    expect(released.find((s) => s.deploymentRef === odd)).toMatchObject({ action: 'updated', released: true });
    expect((await recordsOf(v.slug))[odd]?.record.walkHold).toBeUndefined();
    const [latest] = (await walkRows()).slice(-1);
    expect(latest?.after).toMatchObject({ released: [odd] });
  });

  it('a serving script that does not run the served version is not written, and says to promote again', async () => {
    const tenant = await tenantOf('walk-serving');
    const v = await vertical(appWith(off()), tenant);
    const serving = v.scripts[0]!;
    // A promote under way: the script already runs another version than the directory serves.
    scripts.set(serving, (scripts.get(serving) ?? []).map((b) => (b.name === 'SUBSTRAT_VERSION_ID' ? { ...b, text: ulid() } : b)));
    const walked = await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    expect(walked[0]).toMatchObject({ deploymentRef: serving, action: 'failed', reason: 'serve-in-flight' });
    expect(walked[0]!.held).toBeUndefined();
    expect(calls.filter((c) => c.script === serving && c.kind === 'write')).toEqual([]);
    expect(wireOf(serving)).toEqual({});
    expect((await failuresOf(v.slug))[0]!.message).toMatch(/promote again/);
  });

  it('a script with no record is read back to learn whether it carries the platform’s entry, then given its lists', async () => {
    const tenant = await tenantOf('walk-unrecorded');
    // The push's record is not written (as before records existed): the script has none.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const spy = vi.spyOn(host.admin, 'recordWireAuth').mockRejectedValue(new Error('directory unavailable'));
    const { id, verticalSlug } = await push(appWith(off()), tenant);
    spy.mockRestore();
    const script = deploymentRefFor(verticalSlug, id);
    expect(await recordsOf(verticalSlug)).toEqual({});
    // Under `off` it is not read at all: nothing to give it.
    expect((await walkAll(appWith(off()), { apply: true, limit: 10 })).map((s) => s.action)).toEqual(['unrecorded']);
    expect(calls).toEqual([]);
    expect(moduleFetches).toEqual([]);
    // Under the fleet: its bundle read back, its entry found, its lists given, its record written.
    expect((await walkAll(appWith(fleet()), { apply: true, limit: 10 })).map((s) => s.action)).toEqual(['updated']);
    expect(moduleFetches).toEqual([script]);
    // Its entry's text names no version 2 tag, so it is recorded as verifying version 1 only (K-66):
    // an entry uploaded before version 2 is never counted as knowing it.
    expect((await recordsOf(verticalSlug))[script]?.record).toMatchObject({ envelope: 1, entrySkipped: null, state: 'dual', audience: script });
    // Nor as verifying the stream marker (RFC §3.6, Q5), whose tag its text does not carry either.
    expect((await recordsOf(verticalSlug))[script]?.record.streamMarker).toBeUndefined();
    // Its twin, whose entry was built to verify version 2, is recorded as such.
    vi.spyOn(host.admin, 'recordWireAuth').mockRejectedValueOnce(new Error('directory unavailable'));
    const newer = await push(appWith(off()), tenant);
    const newerScript = deploymentRefFor(newer.verticalSlug, newer.id);
    versionTwo.add(newerScript);
    await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    expect((await recordsOf(newer.verticalSlug))[newerScript]?.record).toMatchObject({ envelope: 2, streamMarker: 1, state: 'dual', audience: newerScript });
    // Built before the MCP line's caller row (#4159), it is not recorded as admitting it; one built after is.
    expect((await recordsOf(newer.verticalSlug))[newerScript]?.record.mcpLineCaller).toBeUndefined();
    vi.spyOn(host.admin, 'recordWireAuth').mockRejectedValueOnce(new Error('directory unavailable'));
    const newest = await push(appWith(off()), tenant);
    const newestScript = deploymentRefFor(newest.verticalSlug, newest.id);
    versionTwo.add(newestScript);
    mcpLine.add(newestScript);
    await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    expect((await recordsOf(newest.verticalSlug))[newestScript]?.record).toMatchObject({ envelope: 2, mcpLineCaller: 1 });
  });

  it('a script with no record that runs without the platform’s entry is skipped by name: no lists, no record saying it verifies', async () => {
    const tenant = await tenantOf('walk-noentry');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const spy = vi.spyOn(host.admin, 'recordWireAuth').mockRejectedValue(new Error('directory unavailable'));
    const { id, verticalSlug } = await push(appWith(off()), tenant);
    spy.mockRestore();
    const script = deploymentRefFor(verticalSlug, id);
    // Uploaded before the platform's entry existed: its modules, read back, hold none.
    unwrapped.add(script);
    calls.length = 0;
    const walked = await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    expect(walked).toEqual([expect.objectContaining({ deploymentRef: script, action: 'skipped', reason: 'no-entry' })]);
    expect(calls).toEqual([]);
    expect(wireOf(script)).toEqual({});
    expect(await recordsOf(verticalSlug)).toEqual({});
    const [latest] = (await walkRows()).slice(-1);
    expect(latest?.after).toMatchObject({ walked: 1, updated: [], skipped: [{ deploymentRef: script, reason: 'no-entry' }] });
  });

  it('a script with no record whose version has no stored manifest is skipped by name, and files no failure', async () => {
    const tenant = await tenantOf('walk-nomanifest');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const spy = vi.spyOn(host.admin, 'recordWireAuth').mockRejectedValue(new Error('directory unavailable'));
    const { id, verticalSlug } = await push(appWith(off()), tenant);
    spy.mockRestore();
    const script = deploymentRefFor(verticalSlug, id);
    // Uploaded before manifests were stored.
    const manifests = vi.spyOn(host.admin, 'versionManifest').mockResolvedValue(null);
    calls.length = 0;
    const walked = await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    expect(walked).toEqual([expect.objectContaining({ deploymentRef: script, action: 'skipped', reason: 'no-manifest' })]);
    expect(calls).toEqual([]);
    expect(await recordsOf(verticalSlug)).toEqual({});
    expect(await failuresOf(verticalSlug)).toEqual([]);
    // A manifest that cannot be READ is still a failure, filed as one.
    manifests.mockRejectedValue(new Error('directory unavailable'));
    expect(await walkAll(appWith(fleet()), { apply: true, limit: 10 })).toEqual([expect.objectContaining({ deploymentRef: script, action: 'failed', reason: 'entry-unknown' })]);
    expect((await failuresOf(verticalSlug)).map((f) => f.stage)).toEqual(['entry-unknown']);
  });

  it('passes over a vertical that is gone, a saved cursor naming one included, and audits a pass that stops with what it did', async () => {
    const app = appWith(off());
    const a = await vertical(app, await tenantOf('walk-gone-a'));
    const b = await vertical(app, await tenantOf('walk-gone-b'));
    // A dry pass stops after a's scripts; a is then deleted, and its cursor saved.
    const first = await pass(appWith(fleet()), { limit: 3 });
    expect(first.scripts.map((s) => s.deploymentRef)).toEqual(a.scripts);
    expect(first.next).not.toBeNull();
    for (const scope of await host.admin.listScopes(person, { vertical: a.slug })) {
      await host.admin.archiveScope(person, scope.tenantId, scope.id);
      await host.admin.reapScope(person, scope.tenantId, scope.id, { force: true });
    }
    await host.admin.deleteVertical(person, a.slug);
    const resumed = await pass(appWith(fleet()), { limit: 10, cursor: first.next });
    expect(resumed.scripts.map((s) => s.deploymentRef)).toEqual(b.scripts);
    expect(resumed.next).toBeNull();

    // A pass that stops on a directory read it cannot make is audited with the scripts it did walk.
    const c = await vertical(app, await tenantOf('walk-gone-c'));
    const list = host.admin.listWireAuth!.bind(host.admin);
    vi.spyOn(host.admin, 'listWireAuth').mockImplementation(async (actor, filter) => {
      if (filter?.verticalSlug === c.slug) throw new Error('directory unavailable');
      return list(actor, filter);
    });
    const res = await walk(appWith(fleet()), { apply: true, limit: 10 });
    expect(res.status).toBe(500);
    vi.restoreAllMocks();
    const [stopped] = (await walkRows()).slice(-1);
    expect(stopped?.after).toMatchObject({ apply: true, walked: 3, updated: b.scripts, next: null, error: expect.stringMatching(/stopped/) });
    expect(JSON.stringify(stopped?.after)).not.toContain('directory unavailable');
  });

  it('a script the walk wrote and could not confirm is always held, on the record as it stands; one with no record claims no lists', async () => {
    const tenant = await tenantOf('walk-truth');
    const v = await vertical(appWith(off()), tenant);
    const serving = v.scripts[0]!;
    const preview = v.scripts[2]!.split('-').at(-1)!.toUpperCase();
    // A promote lands before the walk's write of the serving script lands (its upload records, and the
    // serve moves to another version): the walk's write may have replaced what the promote wrote, so
    // the script is held, on the promote's record, under the promote's version.
    const fresh = { envelope: 1 as const, entrySkipped: null, state: 'legacy-only' as const, audience: null, routerKids: [], platformKids: [], withheld: 'unconfigured' as const };
    writeHook = async (script, next) => {
      if (script !== serving) return next;
      writeHook = null;
      const now = await host.admin.verticalServing(person, v.slug);
      await host.admin.recordWireAuth!(person, { deploymentRef: serving, verticalSlug: v.slug, versionId: preview, record: fresh, recordedAt: new Date(Date.now() + 1000).toISOString() });
      await host.admin.setVerticalServing(person, v.slug, { ref: serving, versionId: preview, doClasses: now!.doClasses, migrationTag: now!.migrationTag });
      return next;
    };
    const walked = await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    expect(walked[0]).toMatchObject({ deploymentRef: serving, action: 'failed', reason: 'serve-in-flight', held: true });
    expect((await recordsOf(v.slug))[serving]).toMatchObject({
      versionId: preview,
      record: { ...fresh, walkHold: { reason: 'serve-in-flight', bindings: [], at: expect.any(String) } },
    });
    // Held: the next ordinary pass leaves it alone rather than calling it current.
    calls.length = 0;
    expect((await walkAll(appWith(fleet()), { apply: true, limit: 10 }))[0]).toMatchObject({ deploymentRef: serving, action: 'held' });
    expect(calls.filter((c) => c.script === serving)).toEqual([]);

    // A script with no record whose update reads back differently: held, claiming no lists.
    const other = await tenantOf('walk-truth-unrecorded');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const spy = vi.spyOn(host.admin, 'recordWireAuth').mockRejectedValue(new Error('directory unavailable'));
    const { id, verticalSlug } = await push(appWith(off()), other);
    spy.mockRestore();
    const script = deploymentRefFor(verticalSlug, id);
    writeHook = (s, next) => (s === script ? next.filter((b) => b.name !== 'SCOPE') : next);
    const second = await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    expect(second.find((s) => s.deploymentRef === script)).toMatchObject({ action: 'failed', reason: 'verify', held: true });
    expect((await recordsOf(verticalSlug))[script]?.record).toEqual({
      envelope: 1,
      entrySkipped: null,
      state: 'legacy-only',
      audience: null,
      routerKids: [],
      platformKids: [],
      withheld: 'unverified',
      // Read from the modules the script runs, as its entry was.
      upCalls: [],
      walkHold: { reason: 'verify', bindings: ['SCOPE'], at: expect.any(String) },
    });
  });

  it('holds a script whose record is newer than the pass when its write cannot be confirmed', async () => {
    const tenant = await tenantOf('walk-newer');
    const v = await vertical(appWith(off()), tenant);
    const odd = v.scripts[2]!;
    // An upload recorded the script after the pass began (its record dated later than any the pass writes).
    const records = await recordsOf(v.slug);
    await host.admin.recordWireAuth!(person, {
      deploymentRef: odd,
      verticalSlug: v.slug,
      versionId: records[odd]!.versionId,
      record: records[odd]!.record,
      recordedAt: new Date(Date.now() + 60_000).toISOString(),
    });
    writeHook = (script, next) => (script === odd ? next.filter((b) => b.name !== 'SCOPE') : next);
    const walked = await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    expect(walked.find((s) => s.deploymentRef === odd)).toMatchObject({ action: 'failed', reason: 'verify', held: true });
    expect((await recordsOf(v.slug))[odd]?.record.walkHold).toMatchObject({ reason: 'verify', bindings: ['SCOPE'] });
    writeHook = null;
    expect((await walkAll(appWith(fleet()), { apply: true, limit: 10 })).find((s) => s.deploymentRef === odd)?.action).toBe('held');
  });

  it('marks a release only when the released script came out current', async () => {
    const tenant = await tenantOf('walk-release');
    const v = await vertical(appWith(off()), tenant);
    const odd = v.scripts[2]!;
    writeHook = (script, next) => (script === odd ? next.filter((b) => b.name !== 'SCOPE') : next);
    await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    // Released, under settings that change it again, and its write still cannot be confirmed: held
    // again, and not marked released.
    const scope = { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' };
    scripts.set(odd, [...(scripts.get(odd) ?? []), scope]);
    const again = await walkAll(appWith(off()), { apply: true, limit: 10, release: [odd] });
    const hit = again.find((s) => s.deploymentRef === odd)!;
    expect(hit).toMatchObject({ action: 'failed', reason: 'verify', held: true });
    expect(hit.released).toBeUndefined();
    expect((await walkRows()).slice(-1)[0]?.after).toMatchObject({ released: [] });
    // Released while its settings read back stripped (secrets only): written from, that read would
    // verify, and the script would be recorded current with its bindings gone. Nothing is written.
    writeHook = null;
    const kept = scripts.get(odd) ?? [];
    scripts.set(odd, kept.filter((b) => b.type === 'secret_text'));
    calls.length = 0;
    const stripped = (await walkAll(appWith(fleet()), { apply: true, limit: 10, release: [odd] })).find((s) => s.deploymentRef === odd)!;
    expect(stripped).toMatchObject({ action: 'failed', reason: 'unidentified' });
    expect(stripped.released).toBeUndefined();
    expect(calls.filter((c) => c.script === odd && c.kind === 'write')).toEqual([]);
    expect((await recordsOf(v.slug))[odd]?.record.walkHold).toBeDefined();
    // Released while it holds its wire state as a secret: written as plain text, it would replace the
    // secret, and the read after could never match. Named, nothing written, still held.
    scripts.set(odd, [...kept.filter((b) => b.name !== 'SUBSTRAT_WIRE_STATE'), { type: 'secret_text', name: 'SUBSTRAT_WIRE_STATE', text: 'hidden' }]);
    calls.length = 0;
    const secret = (await walkAll(appWith(fleet()), { apply: true, limit: 10, release: [odd] })).find((s) => s.deploymentRef === odd)!;
    expect(secret).toMatchObject({ action: 'failed', reason: 'secret-held' });
    expect(secret.released).toBeUndefined();
    expect(calls.filter((c) => c.script === odd && c.kind === 'write')).toEqual([]);
    expect((await recordsOf(v.slug))[odd]?.record.walkHold).toBeDefined();
    expect((await failuresOf(v.slug)).find((f) => f.stage === 'secret-held')?.message).toMatch(/holds SUBSTRAT_WIRE_STATE as a secret binding/);
    // Its positive twin: the write confirmed, released.
    scripts.set(odd, [...kept, scope]);
    expect((await walkAll(appWith(fleet()), { apply: true, limit: 10, release: [odd] })).find((s) => s.deploymentRef === odd)).toMatchObject({
      action: 'updated',
      released: true,
    });
  });

  it('a pass that is done answers it, even when the look past its last script fails', async () => {
    const app = appWith(off());
    const a = await vertical(app, await tenantOf('walk-peek-a'));
    const b = await vertical(app, await tenantOf('walk-peek-b'));
    const serving = host.admin.verticalServing.bind(host.admin);
    vi.spyOn(host.admin, 'verticalServing').mockImplementation(async (actor, slug) => {
      if (slug === b.slug) throw new Error('directory unavailable');
      return serving(actor, slug);
    });
    // The pass walks a's three scripts, then looks one ahead into b, which fails: the pass still answers.
    const done = await pass(appWith(fleet()), { limit: 3 });
    expect(done.scripts.map((s) => s.deploymentRef)).toEqual(a.scripts);
    expect(done.next).not.toBeNull();
    vi.restoreAllMocks();
    // And the next pass, from there, walks b.
    expect((await pass(appWith(fleet()), { limit: 10, cursor: done.next })).scripts.map((s) => s.deploymentRef)).toEqual(b.scripts);
  });

  it('a confirming pass reads every script, whatever its record says, and finds one changed behind it', async () => {
    const tenant = await tenantOf('walk-confirm');
    const v = await vertical(appWith(off()), tenant);
    await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    // Something rewrote one script's bindings behind the walk: its record still says it carries the lists.
    const behind = v.scripts[1]!;
    scripts.set(behind, (scripts.get(behind) ?? []).filter((b) => !WIRE.test(b.name)));
    calls.length = 0;
    expect((await walkAll(appWith(fleet()), { apply: true, limit: 10 })).map((s) => s.action)).toEqual(['current', 'current', 'current']);
    expect(calls).toEqual([]);
    // Confirming, dry: every script read, the one behind found.
    const dry = await walkAll(appWith(fleet()), { confirm: true, limit: 10 });
    expect(dry.map((s) => [s.deploymentRef, s.action])).toEqual([
      [v.scripts[0], 'unchanged'],
      [behind, 'would-change'],
      [v.scripts[2], 'unchanged'],
    ]);
    expect(new Set(calls.map((c) => c.script))).toEqual(new Set(v.scripts));
    expect(calls.every((c) => c.kind === 'read')).toBe(true);
    // Confirming, applied: brought back.
    expect((await walkAll(appWith(fleet()), { confirm: true, apply: true, limit: 10 })).map((s) => s.action)).toEqual(['unchanged', 'updated', 'unchanged']);
    expect(wireOf(behind)[WIRE_STATE_VAR]).toBe('dual');
    const [latest] = (await walkRows()).slice(-1);
    expect(latest?.after).toMatchObject({ confirm: true, apply: true, updated: [behind] });
  });

  it('a script whose door reads without its props says what differs, and an applied pass records what it carries', async () => {
    const v = await vertical(appWith(fleet()), await tenantOf('walk-door'));
    const [serving, lost, held] = v.scripts as [string, string, string];
    const door: ScriptBinding = { type: 'service', name: SCOPE_PROMPTS_BINDING, service: 'cp', entrypoint: SCOPE_PROMPTS_ENTRYPOINT };
    for (const s of v.scripts) scripts.get(s)!.push(door);
    // One lost its state behind its record; one is held by an earlier pass.
    scripts.set(lost, scripts.get(lost)!.filter((b) => b.name !== WIRE_STATE_VAR));
    const before = await recordsOf(v.slug);
    const walkHold = { reason: 'verify' as const, bindings: ['SCOPE'], at: new Date().toISOString() };
    await host.admin.recordWireAuth!(person, { ...before[held]!, record: { ...before[held]!.record, walkHold } });
    // Every script matches but for the one that lost its state: confirmed, door or not.
    expect((await walkAll(appWith(fleet()), { confirm: true, limit: 10 })).map((s) => s.action)).toEqual(['unchanged', 'failed', 'held']);

    // A third router key is listed: no walk can bring it.
    const added = (await generateScopeStoreKeyPair()).publicKey;
    routerKeys = `${routerKeys},${added}`;
    const gives = { state: 'dual', audience: serving, routerKids: [...kids.router, await scopeStoreKeyId(added)], platformKids: kids.platform };
    const carries = { ...gives, routerKids: kids.router };
    calls.length = 0;
    const [dry] = await walkAll(appWith(fleet()), { confirm: true, limit: 10 });
    expect(dry).toMatchObject({ action: 'failed', reason: 'props-unread', changes: [WIRE_ROUTER_KEYS_VAR], differs: { carries, gives, recorded: false } });
    expect((await recordsOf(v.slug))[serving]).toEqual(before[serving]);

    const applied = await walkAll(appWith(fleet()), { confirm: true, apply: true, limit: 10, release: [held] });
    expect(applied.map((s) => [s.reason, s.differs?.recorded, s.differs?.carries === null])).toEqual([
      ['props-unread', true, false],
      ['props-unread', false, true],
      ['props-unread', false, false],
    ]);
    expect(calls.filter((c) => c.kind === 'write')).toEqual([]);
    const after = await recordsOf(v.slug);
    expect(after[serving]).toEqual({ ...before[serving]!, recordedAt: after[serving]!.recordedAt });
    expect(after[serving]!.recordedAt > before[serving]!.recordedAt).toBe(true);
    expect(after[lost]).toEqual(before[lost]);
    expect(after[held]!.record.walkHold).toEqual(walkHold);
    const said = (await failuresOf(v.slug)).map((f) => f.message).join('\n');
    expect(said).toContain(`it carries router keys ${kids.router.join(' ')}, would be given ${gives.routerKids.join(' ')};`);
    expect(said).toContain('its wire settings are missing or cannot be read');
    expect(said).not.toContain(added);

    // The readiness report: confirmed, and out of date, which are two different things to act on.
    const res = await appWith(fleet()).request('/wire-auth/readiness', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' }, body: '{}' });
    const report = (await res.json()) as { scripts: { deploymentRef: string; confirmed: boolean }[]; blockers: { signedOnly: { deploymentRef?: string; reason: string }[] } };
    expect(report.scripts.find((s) => s.deploymentRef === serving)?.confirmed).toBe(true);
    expect(report.scripts.find((s) => s.deploymentRef === lost)?.confirmed).toBe(false);
    expect(report.blockers.signedOnly.filter((b) => b.deploymentRef === serving).map((b) => b.reason)).toContainEqual(expect.stringMatching(/does not carry the key lists/));
  });

  it('a script whose settings differ behind a current record says so', async () => {
    const v = await vertical(appWith(fleet()), await tenantOf('walk-door-behind'));
    const script = v.scripts[0]!;
    const door: ScriptBinding = { type: 'service', name: SCOPE_PROMPTS_BINDING, service: 'cp', entrypoint: SCOPE_PROMPTS_ENTRYPOINT };
    scripts.set(script, [...scripts.get(script)!.map((b) => (b.name === WIRE_ROUTER_KEYS_VAR ? { ...b, text: routerKeys.split(',')[1] } : b)), door]);
    await walkAll(appWith(fleet()), { confirm: true, apply: true, limit: 10 });
    expect((await recordsOf(v.slug))[script]!.record.routerKids).toEqual([kids.router[1]]);
    expect((await failuresOf(v.slug)).map((f) => f.message).join()).toContain('though its record said it was current');
  });

  it('a dry run files no failure and releases nothing; it only reports', async () => {
    const tenant = await tenantOf('walk-dry');
    const v = await vertical(appWith(off()), tenant);
    const odd = v.scripts[2]!;
    writeHook = (script, next) => (script === odd ? next.filter((b) => b.name !== 'SCOPE') : next);
    await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    writeHook = null;
    const filed = (await failuresOf(v.slug)).length;
    // Dry and confirming (so every script is read), naming the held script, with another failing to
    // read: reported, nothing filed or released.
    readFails.add(v.scripts[1]!);
    const dry = await walkAll(appWith(fleet()), { limit: 10, confirm: true, release: [odd] });
    expect(dry.find((s) => s.deploymentRef === odd)).toEqual(expect.objectContaining({ action: 'held' }));
    expect(dry.find((s) => s.deploymentRef === odd)!.released).toBeUndefined();
    expect(dry.find((s) => s.deploymentRef === v.scripts[1])).toMatchObject({ action: 'failed', reason: 'settings' });
    expect((await failuresOf(v.slug)).length).toBe(filed);
    const [latest] = (await walkRows()).slice(-1);
    expect(latest?.after).toMatchObject({ apply: false, released: [] });
    expect((await recordsOf(v.slug))[odd]?.record.walkHold).toBeDefined();
  });

  it('never touches a script the registry does not name', async () => {
    const tenant = await tenantOf('walk-stray');
    await vertical(appWith(off()), tenant);
    scripts.set('stray-script', [{ type: 'plain_text', name: 'X', text: 'y' }]);
    await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    expect(calls.filter((c) => c.script === 'stray-script')).toEqual([]);
    expect(scripts.get('stray-script')).toEqual([{ type: 'plain_text', name: 'X', text: 'y' }]);
  });

  it('is a person’s act, takes JSON, and refuses a body or a cursor it did not give', async () => {
    const app = appWith(fleet());
    await vertical(app, await tenantOf('walk-refuse'));
    // A service token, not a person.
    const token = platformActorId.parse(ulid());
    expect((await walk(app, {}, { [DEV_ACTOR_HEADER]: token })).status).toBe(403);
    expect((await app.request('/wire-auth/walk', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'text/plain' }, body: '{}' })).status).toBe(415);
    expect((await walk(app, {}, { origin: 'https://elsewhere.example' })).status).toBe(403);
    expect((await walk(app, { cursor: 'not-a-cursor' })).status).toBe(422);
    expect((await walk(app, { cursor: 'Not A Slug|x' })).status).toBe(422);
    expect((await walk(app, { cursor: '|x' })).status).toBe(422);
    for (const body of [{ apply: 'yes' }, { limit: 0 }, { limit: 51 }, { extra: 1 }, { release: Array.from({ length: 51 }, (_, i) => `s${i}`) }]) {
      expect((await walk(app, body)).status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
    }
    // None of those reached the runtime, and none wrote a pass.
    expect(calls).toEqual([]);
    expect(await walkRows()).toEqual([]);
  });

  it('refuses a pass, dry or applied, before it walks anything, while the lists are refused', async () => {
    const tenant = await tenantOf('walk-refused');
    const v = await vertical(appWith(fleet()), tenant);
    const before = new Map([...scripts].map(([k, b]) => [k, JSON.stringify(b)]));
    const records = await recordsOf(v.slug);
    calls.length = 0;
    moduleFetches.length = 0;
    for (const [settings, withheld] of [
      [{ routerKeys: `${routerKeys},not-a-key`, platformKeys }, 'lists-refused'],
      [{ routerKeys }, 'lists-refused'],
    ] as const) {
      for (const apply of [false, true]) {
        const res = await walk(appWith(settings), { apply, limit: 10 });
        expect(res.status, `${withheld} ${apply}`).toBe(409);
        expect(await res.text()).toContain(withheld);
        const [row] = (await walkRows()).slice(-1);
        expect(row?.after).toMatchObject({ apply, walked: 0, updated: [], refused: expect.stringContaining(withheld) });
        expect(JSON.stringify(row?.after)).not.toContain(routerKeys.split(',')[0]!);
      }
    }
    // Nothing read, nothing written, nothing recorded.
    expect(calls).toEqual([]);
    expect(moduleFetches).toEqual([]);
    expect(new Map([...scripts].map(([k, b]) => [k, JSON.stringify(b)]))).toEqual(before);
    expect(await recordsOf(v.slug)).toEqual(records);
    // Its positive twin: no list at all is a withdrawal, not a refusal.
    expect((await walk(appWith(off()), { limit: 10 })).status).toBe(200);
  });

  it('walks live scripts only: not a version nobody is bound to, nor an archived scope’s; a named environment’s and an earlier major’s at the version each serves', async () => {
    const app = appWith(fleet());
    const tenant = await tenantOf('walk-live');
    const t = tenantIds.get(tenant)!;
    const v = await vertical(app, tenant);
    await push(app, tenant, true);
    const left = await push(app, tenant, true);
    const gone = await bindTo(t, v.slug, left.id);
    await host.admin.archiveScope(person, t, gone);
    // A named environment serves its preview from a script of its own, and an earlier major keeps its.
    const stage = await bindTo(t, v.slug, v.served, 'staging');
    const environment = { tenantId: t, vertical: v.slug, name: 'staging' };
    await host.admin.defineEnvironment(person, environment);
    const [envRef, majorRef] = [`${v.scripts[0]}_e1`, `${v.scripts[0]}_m1`];
    await host.admin.setEnvironmentServing(person, environment, { ref: envRef, versionId: v.served, doClasses: ['ScopeDO'], migrationTag: 'v1' }, null);
    await host.admin.setScopeServingRef(person, t, stage, envRef);
    const serving = (await host.admin.verticalServing(person, v.slug))!;
    vi.spyOn(host.admin, 'verticalServing').mockResolvedValue({ ...serving, earlier: [{ ref: majorRef, versionId: v.served }] });
    for (const ref of [envRef, majorRef]) scripts.set(ref, (scripts.get(v.scripts[1]!) ?? []).filter((b) => !WIRE.test(b.name)));
    const walked = await walkAll(app, { apply: true, confirm: true, limit: 2 });
    expect(walked.map((s) => [s.deploymentRef, s.kind, s.versionId, s.action])).toEqual([
      [v.scripts[0], 'serving', v.served, 'unchanged'],
      ...[[v.scripts[1], 'version', v.served, 'unchanged'], [v.scripts[2], 'version', expect.any(String), 'unchanged'], [envRef, 'serving', v.served, 'updated'], [majorRef, 'serving', v.served, 'updated']].sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
    ]);
    for (const ref of [envRef, majorRef]) expect(wireOf(ref)[WIRE_AUDIENCE_VAR], ref).toBe(ref);
    // One running another version than its serve recorded is left for a person, as a serving script is.
    scripts.set(envRef, scripts.get(envRef)!.filter((b) => !WIRE.test(b.name)).map((b) => (b.name === 'SUBSTRAT_VERSION_ID' ? { ...b, text: ulid() } : b)));
    expect((await walkAll(app, { apply: true, confirm: true, limit: 10 })).find((s) => s.deploymentRef === envRef)).toMatchObject({ action: 'failed', reason: 'serve-in-flight' });
  });

  it('a pass resumes by script name, whatever its version’s id is spelled like', async () => {
    const app = appWith(off());
    const v = await vertical(app, await tenantOf('walk-ids'));
    // A version published by the publish route, under an id of its own spelling, with its own script.
    const ref = `${v.slug.replace('/', '-')}-custom`;
    scripts.set(ref, [{ type: 'plain_text', name: 'SUBSTRAT_VERSION_ID', text: 'zz-custom-id' }]);
    await host.admin.publishVersion(person, {
      id: 'zz-custom-id', verticalSlug: v.slug, version: '9.9.9', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: ref,
    });
    await bindTo(tenantIds.get('walk-ids')!, v.slug, 'zz-custom-id');
    // A second vertical sorts after it, so a pass that ends on the custom version answers a `next` naming it.
    const after = await vertical(app, await tenantOf('walk-idt'));
    const onIt = await pass(app, { limit: 4 });
    expect(onIt.scripts.at(-1)?.deploymentRef).toBe(ref);
    expect(onIt.next).toBe(`${v.slug}|${ref}`);
    // And the next pass takes that cursor, and walks on from it.
    const rest = await pass(app, { limit: 10, cursor: onIt.next });
    expect(rest.scripts.map((s) => s.deploymentRef)).toEqual(after.scripts);
    expect(rest.next).toBeNull();
  });

  it('a hold keeps 64 binding names and counts the rest; a hold that cannot be written is retried, then said', async () => {
    const tenant = await tenantOf('walk-many');
    const v = await vertical(appWith(off()), tenant);
    const odd = v.scripts[2]!;
    const extra = Array.from({ length: 70 }, (_, i) => ({ type: 'plain_text', name: `EXTRA_${String(i).padStart(2, '0')}`, text: 'x' }));
    scripts.set(odd, [...(scripts.get(odd) ?? []), ...extra]);
    writeHook = (script, next) => (script === odd ? next.filter((b) => !b.name.startsWith('EXTRA_')) : next);
    const walked = await walkAll(appWith(fleet()), { apply: true, limit: 10 });
    const hit = walked.find((s) => s.deploymentRef === odd)!;
    expect(hit).toMatchObject({ action: 'failed', reason: 'verify', held: true });
    expect(hit.bindings).toHaveLength(64);
    expect(hit.more).toBe(6);
    const hold = (await recordsOf(v.slug))[odd]?.record.walkHold;
    expect(hold?.bindings).toHaveLength(64);
    expect(hold?.more).toBe(6);
    const message = (await failuresOf(v.slug)).find((f) => f.message.includes(`'${odd}'`))?.message;
    expect(message).toMatch(/and 6 more; held until a person looks; their types: EXTRA_00 expected plain_text, read none; /);
    // The types of the first eight, and a count of the rest.
    expect(message).toMatch(/EXTRA_07 expected plain_text, read none; and 62 more$/);

    // A hold write that fails is tried once more, and the failure says it could not be written.
    writeHook = null;
    const other = v.scripts[1]!;
    writeHook = (script, next) => (script === other ? next.filter((b) => b.name !== 'SCOPE') : next);
    const record = host.admin.recordWireAuth!.bind(host.admin);
    let refusedHolds = 0;
    vi.spyOn(host.admin, 'recordWireAuth').mockImplementation(async (actor, input) => {
      if (input.deploymentRef === other && input.record.walkHold) {
        refusedHolds += 1;
        throw new Error('directory unavailable');
      }
      return record(actor, input);
    });
    const second = await walkAll(appWith(off()), { apply: true, limit: 10 });
    vi.restoreAllMocks();
    expect(refusedHolds).toBe(2);
    const failedHold = second.find((s) => s.deploymentRef === other)!;
    expect(failedHold).toMatchObject({ action: 'failed', reason: 'verify' });
    expect(failedHold.held).toBeUndefined();
    expect((await failuresOf(v.slug)).find((f) => f.message.includes(`'${other}'`))?.message).toMatch(/the hold itself could not be written/);
  });

  it('answers 501 where no settings endpoint is configured', async () => {
    const app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async () => person,
    });
    expect((await walk(app, {})).status).toBe(501);
  });
});
