import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlaneUsageError } from '@substrat-run/control-plane-client';
import { HELD_SOURCE_UNRESOLVED, SOURCE_SNAPSHOT_HEADER, SOURCE_SNAPSHOT_LAST } from '@substrat-run/contracts';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindSurfaceHostname, listVerticalHostnames, unbindHostname, verifyHostname } from '../src/hostnames.js';
import { printInstalls } from '../src/installs.js';
import { requestPublish, setListing } from '../src/listing.js';
import { exchangeLoginCode } from '../src/login.js';
import { promote } from '../src/promote.js';
import { createPreview, deletePreview, listPreviews } from '../src/preview.js';
import { HELD_INDEX_WORTH_BYTES, followSourceBuild, followTarget, nextVersion, uploadSource } from '../src/push.js';
import {
  adoptScopeServing,
  adoptVerticalServing,
  provisionScope,
  pullScope,
  rebindScopeVertical,
  restoreScope,
  scopeStatus,
} from '../src/scope.js';
import { printVersions } from '../src/versions.js';
import { fetchWhoami } from '../src/whoami.js';

/**
 * What the CLI puts on the wire and what it prints when the plane answers badly, command by
 * command (#971). The control plane is reached through `ControlPlaneBuilderClient` now; these
 * tests are written against the global `fetch` and the printed message only, so they hold for
 * any implementation — they were first run against the hand-rolled one — and a drift in a URL,
 * a verb, a header, a body or a sentence is a red test here rather than a changed CLI.
 */

const CP = 'https://cp.test/api';
const HEADER = { authorization: 'Bearer tok', 'x-substrat-tenant': 'acme' };
const JSON_TYPE = { 'content-type': 'application/json' };
const T = '01HZZZZZZZZZZZZZZZZZZZZZZT';
const S = '01HZZZZZZZZZZZZZZZZZZZZZZS';

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Answer = Response | Error | (() => Response | Promise<Response>);

let seen: Seen[];
let answers: Answer[];
const realFetch = globalThis.fetch;

/** Queue answers (the last repeats); every request is recorded. */
function plane(...queue: Answer[]): void {
  answers = queue;
  seen = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    seen.push({
      url: String(url),
      method: init.method ?? 'GET',
      headers: { ...(init.headers as Record<string, string> | undefined) },
      body: init.body,
    });
    const next = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next() : next.clone();
  });
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const page = (entries: unknown[], nextCursor: string | null = null) => json({ entries, nextCursor });
const problem = (status: number, detail: string, code: string) =>
  json({ type: 'about:blank', title: code, status, detail, code }, status);

let out: string[];
let err: string[];
beforeEach(() => {
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => void out.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a) => void err.push(a.join(' ')));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  globalThis.fetch = realFetch;
});

/** The stale-CLI nudge prints only on a TTY. */
function onTty(): void {
  Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true });
}
afterEach(() => {
  Object.defineProperty(process.stderr, 'isTTY', { value: undefined, configurable: true });
});
const STALE = { 'x-substrat-cli-latest-version': '999.0.0' };

describe('whoami', () => {
  it('GETs /auth/whoami with the credential map and nothing else', async () => {
    plane(json({ user: { id: 'u' }, tenants: [] }));
    await expect(fetchWhoami(CP, HEADER)).resolves.toEqual({ user: { id: 'u' }, tenants: [] });
    expect(seen).toEqual([{ url: `${CP}/auth/whoami`, method: 'GET', headers: HEADER, body: undefined }]);
  });

  it('drops a trailing slash on the base', async () => {
    plane(json({ user: null, tenants: [] }));
    await fetchWhoami(`${CP}/`, HEADER);
    expect(seen[0]!.url).toBe(`${CP}/auth/whoami`);
  });

  it('a refusal prints the status and the first 200 characters of the body', async () => {
    plane(new Response('x'.repeat(500), { status: 403 }));
    await expect(fetchWhoami(CP, HEADER)).rejects.toThrow(`whoami failed (403): ${'x'.repeat(200)}`);
  });

  it('a 2xx that is a web page says the URL is probably not the API base', async () => {
    plane(new Response('<!doctype html><html>', { status: 200 }));
    await expect(fetchWhoami(CP, HEADER)).rejects.toThrow(/got HTML, not JSON, from https:\/\/cp\.test\/api\/auth\/whoami/);
  });

  it('a network failure is the very error fetch threw', async () => {
    const boom = new TypeError('fetch failed');
    plane(boom);
    await expect(fetchWhoami(CP, HEADER)).rejects.toBe(boom);
  });

  it('never prints the stale-CLI nudge (only push, promote and preview ever did)', async () => {
    onTty();
    plane(json({ user: null, tenants: [] }, 200, STALE));
    await fetchWhoami(CP, HEADER);
    expect(err).toEqual([]);
  });
});

describe('publish and unpublish', () => {
  it('setListing POSTs {"listed"} with the JSON type', async () => {
    plane(json({ slug: 'acme/crm', listed: false }));
    await expect(setListing({ controlPlaneUrl: CP, header: HEADER, slug: 'acme/crm', listed: false })).resolves.toEqual({
      slug: 'acme/crm',
      listed: false,
    });
    expect(seen).toEqual([
      { url: `${CP}/verticals/acme%2Fcrm/listing`, method: 'POST', headers: { ...HEADER, ...JSON_TYPE }, body: '{"listed":false}' },
    ]);
  });

  it('names the verb in the refusal and cuts the body at 300', async () => {
    plane(new Response('y'.repeat(400), { status: 403 }));
    await expect(setListing({ controlPlaneUrl: CP, header: HEADER, slug: 's', listed: true })).rejects.toThrow(
      `publish failed (403): ${'y'.repeat(300)}`,
    );
    await expect(setListing({ controlPlaneUrl: CP, header: HEADER, slug: 's', listed: false })).rejects.toThrow(
      /^unpublish failed \(403\): /,
    );
  });

  it('requestPublish POSTs an empty object and reports a refusal', async () => {
    plane(new Response(null, { status: 202 }));
    await requestPublish({ controlPlaneUrl: CP, header: HEADER, slug: 's' });
    expect(seen).toEqual([
      { url: `${CP}/verticals/s/publish-request`, method: 'POST', headers: { ...HEADER, ...JSON_TYPE }, body: '{}' },
    ]);
    plane(new Response('not yours', { status: 403 }));
    await expect(requestPublish({ controlPlaneUrl: CP, header: HEADER, slug: 's' })).rejects.toThrow(
      'publish request failed (403): not yours',
    );
  });
});

describe('login', () => {
  it('exchanges the code with the JSON type and NO credential', async () => {
    plane(json({ token: 'session' }));
    await expect(exchangeLoginCode(CP, 'c0de', 'verif')).resolves.toBe('session');
    expect(seen).toEqual([
      { url: `${CP}/auth/cli/token`, method: 'POST', headers: JSON_TYPE, body: '{"code":"c0de","verifier":"verif"}' },
    ]);
  });

  it('reports a refusal, an absent token and a web page', async () => {
    plane(new Response('expired', { status: 400 }));
    await expect(exchangeLoginCode(CP, 'c', 'v')).rejects.toThrow('token exchange failed (400): expired');
    plane(json({}));
    await expect(exchangeLoginCode(CP, 'c', 'v')).rejects.toThrow('token exchange returned no token');
    plane(new Response('<html>', { status: 200 }));
    await expect(exchangeLoginCode(CP, 'c', 'v')).rejects.toThrow(/got HTML, not JSON/);
  });
});

describe('hostnames', () => {
  it('lists with the JSON type on a GET (it always sent one), walking the cursor at 200', async () => {
    plane(page([{ hostname: 'a', verticalSlug: 'crm' }], 'next'), page([{ hostname: 'b', verticalSlug: 'acme/crm' }]));
    const rows = await listVerticalHostnames(CP, HEADER, T, 'crm');
    expect(rows.map((r) => r.hostname)).toEqual(['a', 'b']);
    expect(seen.map((r) => [r.url, r.method, r.headers])).toEqual([
      [`${CP}/hostnames?tenantId=${T}&limit=200`, 'GET', { ...HEADER, ...JSON_TYPE }],
      [`${CP}/hostnames?tenantId=${T}&limit=200&cursor=next`, 'GET', { ...HEADER, ...JSON_TYPE }],
    ]);
  });

  it('verifies with a POST and unbinds with a DELETE, both carrying the JSON type', async () => {
    plane(json({ hostname: 'a.example', status: 'active' }));
    await verifyHostname(CP, HEADER, 'a.example');
    await unbindHostname(CP, HEADER, 'a.example').catch(() => undefined);
    expect(seen.map((r) => [r.url, r.method, r.headers, r.body])).toEqual([
      [`${CP}/hostnames/a.example/verify`, 'POST', { ...HEADER, ...JSON_TYPE }, undefined],
      [`${CP}/hostnames/a.example`, 'DELETE', { ...HEADER, ...JSON_TYPE }, undefined],
    ]);
  });

  it('reads a refusal as "<status>: <detail>", else the raw body', async () => {
    plane(json({ title: 'Bad Request', status: 400, detail: 'a bare public suffix' }, 400));
    await expect(verifyHostname(CP, HEADER, 'x')).rejects.toThrow('400: a bare public suffix');
    // An older plane answers `error` alone.
    plane(json({ error: 'a bare public suffix' }, 400));
    await expect(verifyHostname(CP, HEADER, 'x')).rejects.toThrow('400: a bare public suffix');
    plane(new Response('upstream sad', { status: 502 }));
    await expect(verifyHostname(CP, HEADER, 'x')).rejects.toThrow('502: upstream sad');
  });

  it('an unbind answered with an empty body is read as the non-JSON answer it is', async () => {
    plane(new Response(null, { status: 204 }));
    await expect(unbindHostname(CP, HEADER, 'a.example')).rejects.toThrow(/non-JSON response from https:\/\/cp\.test\/api\/hostnames\/a\.example/);
  });
});

describe('versions and installs', () => {
  it('versions reads the paged list and the channels with the credential map only', async () => {
    plane(page([{ id: '01B', version: '0.2.0', admission: 'admitted' }]), page([{ channel: 'prod', versionId: '01B' }]));
    await printVersions(CP, HEADER, 'crm');
    expect(seen.map((r) => [r.url, r.method, r.headers])).toEqual([
      [`${CP}/verticals/crm/versions?limit=200`, 'GET', HEADER],
      [`${CP}/verticals/crm/channels?limit=200`, 'GET', HEADER],
    ]);
    expect(out.join('\n')).toContain('0.2.0');
  });

  it('a refused read prints the problem document, code and detail — not the raw body', async () => {
    plane(problem(403, 'you do not own crm', 'permission_denied'));
    await expect(printVersions(CP, HEADER, 'crm')).rejects.toThrow(
      'control-plane read failed (403 permission_denied): you do not own crm',
    );
  });

  it('a network failure on a read is the error fetch threw', async () => {
    const boom = new TypeError('fetch failed');
    plane(boom);
    await expect(printVersions(CP, HEADER, 'crm')).rejects.toBe(boom);
  });

  it('installs reads the tenant’s scopes, then the hostnames that serve them', async () => {
    plane(
      page([{ id: S, name: 'Acme CRM', status: 'active', vertical: 'crm', forkedFrom: null, createdAt: '2026-01-01T00:00:00Z' }]),
      page([{ hostname: 'crm.example', scopeId: S, verticalSlug: 'crm', status: 'active', canonical: true }]),
    );
    await printInstalls(CP, HEADER, T, 'crm');
    expect(seen.map((r) => [r.url, r.headers])).toEqual([
      [`${CP}/scopes?tenantId=${T}&limit=200`, HEADER],
      [`${CP}/hostnames?tenantId=${T}&limit=200`, { ...HEADER, ...JSON_TYPE }],
    ]);
    expect(out.join('\n')).toContain('crm.example');
  });
});

describe('installs --active and hostnames bind --canonical (#4590)', () => {
  const scope = (id: string, status: string) =>
    ({ id, name: id, status, vertical: 'crm', forkedFrom: null, createdAt: '2026-01-01T00:00:00Z' });

  it('--active leaves out an install that is not serving', async () => {
    plane(page([scope('01AAA', 'active'), scope('01BBB', 'archived'), scope('01CCC', 'provisioning')]), page([]));
    await printInstalls(CP, HEADER, T, 'crm', true, true);
    expect(JSON.parse(out.join('')).map((r: { scopeId: string }) => r.scopeId)).toEqual(['01AAA']);
  });

  it('without it every install is listed', async () => {
    plane(page([scope('01AAA', 'active'), scope('01BBB', 'archived')]), page([]));
    await printInstalls(CP, HEADER, T, 'crm', true);
    expect(JSON.parse(out.join('')).map((r: { scopeId: string }) => r.scopeId)).toEqual(['01BBB', '01AAA']);
  });

  it('a bind is an alias unless --canonical, and the first of a surface is canonical either way', async () => {
    const own = { hostname: 'crm.example', scopeId: S, verticalSlug: 'crm', surface: 'app', status: 'active', canonical: true };
    const bound = (canonical: boolean) =>
      json({ hostname: 'shop.example', scopeId: S, surface: 'app', status: 'verifying', canonical });
    plane(page([own]), bound(false), page([own]), bound(true), page([]), bound(true));
    const base = { controlPlaneUrl: CP, header: HEADER, tenantId: T, slug: 'crm', surface: 'app', domain: 'shop.example' };
    await bindSurfaceHostname(base);
    await bindSurfaceHostname({ ...base, canonical: true });
    await bindSurfaceHostname({ ...base, scope: S });
    const posted = seen.filter((r) => r.method === 'POST').map((r) => JSON.parse(String(r.body)).canonical);
    expect(posted).toEqual([false, true, true]);
  });
});

describe('a platform hostname is derived from a platform hostname, not a custom domain (#4590)', () => {
  it('after a custom domain became canonical, the mint still uses the platform base', async () => {
    const row = (hostname: string, canonical: boolean, customHostnameId: string | null) =>
      ({ hostname, scopeId: S, verticalSlug: 'crm', surface: 'app', status: 'active', canonical, customHostnameId });
    plane(
      page([row('shop.acme.test', true, 'ch1'), row('crm.apps.example', false, null)]),
      json({ hostname: 'x', scopeId: S, surface: 'app', status: 'active', canonical: false }),
    );
    await bindSurfaceHostname({ controlPlaneUrl: CP, header: HEADER, tenantId: T, slug: 'crm', surface: 'admin' });
    const bound = seen.filter((r) => r.method === 'POST').map((r) => JSON.parse(String(r.body)).hostname);
    expect(bound).toEqual(['crm-admin.apps.example']);
  });
});

describe('promote', () => {
  const opts = { controlPlaneUrl: CP, header: HEADER, slug: 'acme/crm', channel: 'prod', versionId: '01V' };

  it('POSTs the version, and the acknowledgement only when one was given', async () => {
    plane(json({ channel: 'prod', versionId: '01V' }));
    await promote(opts);
    await promote({ ...opts, acknowledge: { permissionChange: true } });
    expect(seen.map((r) => [r.url, r.method, r.headers, r.body])).toEqual([
      [`${CP}/verticals/acme%2Fcrm/channels/prod/promote`, 'POST', { ...HEADER, ...JSON_TYPE }, '{"versionId":"01V"}'],
      [
        `${CP}/verticals/acme%2Fcrm/channels/prod/promote`,
        'POST',
        { ...HEADER, ...JSON_TYPE },
        '{"versionId":"01V","acknowledge":{"permissionChange":true}}',
      ],
    ]);
  });

  it('nudges a stale CLI off a SUCCESS and off a REFUSAL — and stays quiet off a tty', async () => {
    onTty();
    plane(json({ channel: 'prod', versionId: '01V' }, 200, STALE));
    await promote(opts);
    expect(err.join('\n')).toMatch(/a newer substrat CLI is available \(999\.0\.0/);
    err.length = 0;
    plane(json({ title: 'x', detail: 'nope', code: 'conflict' }, 409, STALE));
    await expect(promote(opts)).rejects.toThrow('promote failed (409 conflict): nope');
    expect(err.join('\n')).toMatch(/a newer substrat CLI is available/);
    Object.defineProperty(process.stderr, 'isTTY', { value: false, configurable: true });
    err.length = 0;
    plane(json({ channel: 'prod', versionId: '01V' }, 200, STALE));
    await promote(opts);
    expect(err).toEqual([]);
  });

  it('a refusal that is not a digest one is the problem line alone — no diff reads', async () => {
    plane(problem(404, 'no such version', 'not_found'));
    await expect(promote(opts)).rejects.toThrow(/^promote failed \(404 not_found\): no such version$/);
    expect(seen).toHaveLength(1);
  });

  it('a network failure says what fetch said and keeps its error as the cause; a web page names the likely fix', async () => {
    const boom = new TypeError('fetch failed');
    plane(boom);
    const lost = await promote(opts).then(() => null, (e: Error) => e);
    expect(lost?.message).toContain('no answer from the control plane (fetch failed)');
    expect(lost?.cause).toBe(boom);
    plane(new Response('<html>', { status: 200 }));
    await expect(promote(opts)).rejects.toThrow(/got HTML, not JSON/);
  });
});

describe('scope tools', () => {
  const base = { controlPlaneUrl: CP, header: HEADER, tenantId: T, scopeId: S };
  const scopeUrl = `${CP}/tenants/${T}/scopes/${S}`;

  it('pull GETs the export (full only when asked), refuses with the problem detail, and writes the dump', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wire-pull-'));
    const dump = { tenantId: T, scopeId: S, capturedAt: '2026-01-01T00:00:00Z', masked: true, tables: [] };
    plane(json(dump));
    await pullScope({ ...base, full: false, outDir: dir });
    expect(seen).toEqual([{ url: `${scopeUrl}/export`, method: 'GET', headers: HEADER, body: undefined }]);
    expect(existsSync(dir) && readdirSync(dir).length).toBe(1);
    plane(json(dump));
    await pullScope({ ...base, full: true, outDir: dir });
    expect(seen[0]!.url).toBe(`${scopeUrl}/export?full=true`);
    plane(problem(403, 'staff only', 'permission_denied'));
    await expect(pullScope({ ...base, full: false, outDir: dir })).rejects.toThrow('staff only');
    plane(new Response('bad', { status: 502, statusText: 'Bad Gateway' }));
    await expect(pullScope({ ...base, full: false, outDir: dir })).rejects.toThrow('pull refused: 502 Bad Gateway');
  });

  it('provision POSTs with the JSON type and no body, and says what it could not mint', async () => {
    plane(json({ owner: 'u@x', storeError: 'no token' }));
    await provisionScope(base);
    expect(seen).toEqual([{ url: `${scopeUrl}/provision`, method: 'POST', headers: { ...HEADER, ...JSON_TYPE }, body: undefined }]);
    expect(out.join('\n')).toMatch(/could NOT be minted[\s\S]*no token/);
    plane(new Response(null, { status: 500, statusText: 'Internal Server Error' }));
    await expect(provisionScope(base)).rejects.toThrow('provision refused: 500 Internal Server Error');
  });

  it('provision with no owner of record (#2263) never says the owner was re-granted', async () => {
    plane(json({ owner: null }));
    await provisionScope(base);
    const said = out.join('\n');
    expect(said).toMatch(/owner was NOT re-sourced[\s\S]*locked-out owner is NOT repaired/);
    expect(said).not.toMatch(/re-granted;|logins restored/);
    // Twin: an owner in the answer is the lockout repair, and says so.
    out.length = 0;
    plane(json({ owner: 'u@x' }));
    await provisionScope(base);
    expect(out.join('\n')).toMatch(/owner u@x re-granted; logins restored/);
    expect(out.join('\n')).not.toMatch(/NOT re-sourced/);
  });

  it('adopt-serving sends the acknowledgement only when asked and names what a refusal would break', async () => {
    plane(json({ servingRef: 'v1', tables: 3 }));
    await adoptScopeServing(base);
    await adoptScopeServing({ ...base, ackExportBreak: true });
    expect(seen.map((r) => [r.url, r.body])).toEqual([
      [`${scopeUrl}/adopt-serving`, '{}'],
      [`${scopeUrl}/adopt-serving`, '{"acknowledge":{"exportBreak":true}}'],
    ]);
    plane(new Response('<html>', { status: 200 }));
    await expect(adoptScopeServing(base)).rejects.toThrow(/got HTML, not JSON/);
    plane(new Response('x', { status: 500, statusText: 'Server Error' }));
    await expect(adoptScopeServing(base)).rejects.toThrow('adopt-serving refused: 500 Server Error');
  });

  it('restore prints the headline and the loader’s complaint, as the control plane sends them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wire-restore-'));
    const file = join(dir, 'backup.dump.json');
    writeFileSync(file, JSON.stringify({ tables: [] }));
    plane(json({ title: 'Unprocessable', status: 422, detail: 'table x has no DDL', error: 'restore failed — the backup could not be loaded' }, 422));
    await expect(restoreScope({ ...base, file })).rejects.toThrow('restore failed — the backup could not be loaded — table x has no DDL');
    plane(new Response('nope', { status: 500, statusText: 'Server Error' }));
    await expect(restoreScope({ ...base, file })).rejects.toThrow('restore refused: 500 Server Error');
    plane(new Response(null, { status: 200 }));
    await restoreScope({ ...base, file });
    expect(seen[0]).toMatchObject({ url: `${scopeUrl}/restore`, method: 'POST', headers: { ...HEADER, ...JSON_TYPE } });
  });

  it('status reads the record, the health, then how far the scope migrated — and shows the record when the reads fail', async () => {
    const record = { slug: 'crm', name: 'CRM', status: 'active', vertical: 'crm', verticalVersionId: '01V', createdAt: 'now' };
    const down = () => new Response('down', { status: 503 });
    const status = async (schemaVersion: string, migrations: Response) => {
      out.length = 0;
      plane(json({ ...record, schemaVersion }), down(), migrations);
      await scopeStatus(base);
      const at = out.findIndex((line) => line.startsWith('schema'));
      return out.slice(at, out.findIndex((line) => line.startsWith('created')));
    };

    // A control plane without the route: the recorded count, as before.
    expect(await status('1', down())).toEqual(['schema    1 migration(s) applied']);
    expect(seen.map((r) => [r.url, r.headers])).toEqual([
      [scopeUrl, HEADER],
      [`${scopeUrl}/health`, HEADER],
      [`${scopeUrl}/migration-status`, HEADER],
    ]);
    expect(out.join('\n')).toContain(`scope     ${S}`);
    // '0' is what every hosted app's scope holds, whatever ran: no record, not "none applied".
    expect(await status('0', down())).toEqual(['schema    unknown (the control plane did not answer)']);
    expect(await status('0', json({ known: false, reason: 'app-no-answer' }))).toEqual([
      'schema    unknown (the app did not answer in time)',
    ]);

    const known = { known: true, versionId: '01V', version: '1.4.0', total: 13 };
    expect(await status('0', json({ ...known, applied: 13, missing: [] }))).toEqual([
      'schema    13 of 13 migration(s) applied (version 1.4.0)',
    ]);
    const missing = Array.from({ length: 12 }, (_, i) => ({ moduleId: '@acme/notes', version: `${i + 2}-next` }));
    const partial = await status('0', json({ ...known, applied: 1, missing }));
    expect(partial[0]).toBe('schema    1 of 13 migration(s) applied (version 1.4.0)');
    expect(partial[1]).toBe('          missing @acme/notes 2-next');
    expect(partial.slice(-2)).toEqual([
      '          and 2 more',
      '          a scope migrates on its next use, so a missing one is not by itself a failure',
    ]);

    plane(problem(404, 'unknown scope', 'not_found'));
    await expect(scopeStatus(base)).rejects.toThrow('unknown scope');
  });

  it('rebind sends only what was asked, and a refusal keeps the plane’s own words', async () => {
    plane(json({ servingRef: 'v2', tables: 4 }));
    await rebindScopeVertical({ ...base, vertical: 'acme/crm', ackMigrations: false });
    await rebindScopeVertical({ ...base, vertical: 'acme/crm', ackMigrations: true, abandonData: true, ackExportBreak: true });
    expect(seen.map((r) => r.body)).toEqual([
      '{"vertical":"acme/crm"}',
      '{"vertical":"acme/crm","ackMigrations":true,"abandonData":true,"acknowledge":{"exportBreak":true}}',
    ]);
    expect(seen[0]!.url).toBe(`${scopeUrl}/rebind-vertical`);
    plane(problem(409, 'digests differ', 'conflict'));
    await expect(rebindScopeVertical({ ...base, vertical: 'v', ackMigrations: false })).rejects.toThrow('digests differ');
  });

  // #2347: a migration acknowledgement answers the rebind review it was read with.
  const DIGEST = 'a'.repeat(64);
  const REVIEW = {
    base: { vertical: 'acme/old', versionId: '01B' },
    target: { vertical: 'acme/crm', versionId: '01T' },
    digestsMatch: false,
    migrations: { added: [{ moduleId: 'crm', version: '0002-notes', sql: 'ALTER TABLE t ADD COLUMN n TEXT;' }], changed: [], total: 1, truncated: false },
    migrationsWithheld: false,
    review: { base: '01B', digest: DIGEST },
  };
  const reasoned = (status: number, detail: string, reason: string) =>
    json({ type: 'about:blank', title: 'precondition_failed', status, detail, code: 'precondition_failed', reason }, status);

  it('rebind sends the review it was given, beside the acknowledgement', async () => {
    plane(json({ servingRef: 'v2', tables: 1 }));
    await rebindScopeVertical({ ...base, vertical: 'acme/crm', ackMigrations: true, review: { base: '01B', digest: DIGEST } });
    expect(seen.map((r) => r.body)).toEqual([
      `{"vertical":"acme/crm","ackMigrations":true,"acknowledge":{"review":{"base":"01B","digest":"${DIGEST}"}}}`,
    ]);
  });

  for (const [what, answer] of [
    ['the digest refusal', problem(409, "migration surfaces differ across lineages ('acme/old' g1 → 'acme/crm' g2) — read the rebind review", 'conflict')],
    ['a stale review', reasoned(412, 'the rebind review is stale: …', 'rebind_review_stale')],
    ['an unbound acknowledgement', reasoned(412, 'acknowledging the migrations of a rebind needs the review it answers', 'rebind_review_unbound')],
  ] as const) {
    it(`${what} is answered by the migrations as they stand now, and the token read with them`, async () => {
      plane(answer, json(REVIEW));
      const e = await rebindScopeVertical({ ...base, vertical: 'acme/crm', ackMigrations: true }).then(() => null, (x: Error) => x);
      expect(seen.map((r) => [r.method, r.url])).toEqual([
        ['POST', `${scopeUrl}/rebind-vertical`],
        ['GET', `${scopeUrl}/rebind-review?vertical=acme%2Fcrm`],
      ]);
      expect(e?.message).toContain('scope runs acme/old 01B; acme/crm serves 01T.');
      expect(e?.message).toContain('+ crm 0002-notes');
      expect(e?.message).toContain('ALTER TABLE t ADD COLUMN n TEXT;');
      expect(e?.message).toContain(`re-run with --ack-migrations and --review 01B:${DIGEST}`);
    });
  }

  it('a review whose SQL is withheld says so, and still prints the token to acknowledge it with', async () => {
    plane(reasoned(412, 'unbound', 'rebind_review_unbound'), json({ ...REVIEW, migrations: null, migrationsWithheld: true }));
    const e = await rebindScopeVertical({ ...base, vertical: 'acme/crm', ackMigrations: true }).then(() => null, (x: Error) => x);
    expect(e?.message).toContain('the migration digests differ; the SQL is shown only to the owner of both apps');
    expect(e?.message).not.toContain('SQL not available');
    expect(e?.message).toContain(`--review 01B:${DIGEST}`);
  });

  it("a refusal that is not the rebind review's is left alone: no second read", async () => {
    plane(reasoned(412, 'the promote review is stale', 'promote_review_stale'));
    await expect(rebindScopeVertical({ ...base, vertical: 'acme/crm', ackMigrations: true })).rejects.toThrow('the promote review is stale');
    expect(seen).toHaveLength(1);
  });

  it('a review that cannot be read is said so, and the refusal still stands', async () => {
    plane(reasoned(412, 'stale', 'rebind_review_stale'), problem(404, 'not found', 'not_found'));
    await expect(rebindScopeVertical({ ...base, vertical: 'acme/crm', ackMigrations: true })).rejects.toThrow(
      /stale\n\n\(the rebind review could not be read: not found\)/,
    );
  });

  it('adopt-serving for a whole vertical reports what it managed before it stopped', async () => {
    plane(json({ adopted: ['a', 'b'], alreadyAdopted: ['c'] }));
    await adoptVerticalServing({ controlPlaneUrl: CP, header: HEADER, slug: 'acme/crm' });
    expect(seen).toEqual([
      { url: `${CP}/verticals/acme%2Fcrm/adopt-serving`, method: 'POST', headers: { ...HEADER, ...JSON_TYPE }, body: '{}' },
    ]);
    expect(out.join('\n')).toContain('adopted 2 scope(s), 1 already');
    plane(json({ detail: 'scope d failed', adopted: ['a'], alreadyAdopted: ['b'] }, 500));
    await expect(adoptVerticalServing({ controlPlaneUrl: CP, header: HEADER, slug: 's' })).rejects.toThrow(
      'scope d failed (adopted 2 before stopping)',
    );
    plane(new Response('plain', { status: 200 }));
    out.length = 0;
    await adoptVerticalServing({ controlPlaneUrl: CP, header: HEADER, slug: 's' });
    expect(out.join('\n')).toContain('adopted 0 scope(s), 0 already');
  });
});

describe('preview', () => {
  const base = { controlPlaneUrl: CP, header: HEADER, slug: 'helpdesk' };

  it('every preview call carries the JSON type, reads and deletes included', async () => {
    const all: Seen[] = [];
    plane(json({ scopeId: 'S', hostname: 'h', url: 'u', versionId: 'v', reused: false }));
    await createPreview({ ...base, tag: 'pr-7', versionId: 'v' });
    all.push(...seen);
    plane(json({ deleted: 'S' }));
    await deletePreview({ ...base, tag: 'pr-7' });
    all.push(...seen);
    plane(json([]));
    await listPreviews(base);
    all.push(...seen);
    expect(all.map((r) => [r.url, r.method, r.headers])).toEqual([
      [`${CP}/verticals/helpdesk/previews`, 'POST', { ...HEADER, ...JSON_TYPE }],
      [`${CP}/verticals/helpdesk/previews/pr-7`, 'DELETE', { ...HEADER, ...JSON_TYPE }],
      [`${CP}/verticals/helpdesk/previews`, 'GET', { ...HEADER, ...JSON_TYPE }],
    ]);
  });

  it('a request the client refuses to send (two credentials) is thrown once — no retry, no backoff, no warning', async () => {
    const both = { 'x-service-token': 't', 'x-platform-actor': 'a' };
    const calls: Array<[string, () => Promise<unknown>]> = [
      ['create (after-handler-ended)', () => createPreview({ ...base, header: both, tag: 'pr-1', versionId: 'v' })],
      ['list (idempotent)', () => listPreviews({ ...base, header: both })],
      ['delete (idempotent)', () => deletePreview({ ...base, header: both, tag: 'pr-1' })],
    ];
    for (const [, call] of calls) {
      plane(json([]));
      const warned = vi.mocked(console.warn).mock.calls.length;
      await expect(call()).rejects.toBeInstanceOf(ControlPlaneUsageError);
      expect(seen).toHaveLength(0);
      expect(vi.mocked(console.warn).mock.calls.length).toBe(warned);
    }
  });

  it('a dropped connection on an idempotent call IS still retried and announced (the positive twin — fetch throws TypeError)', async () => {
    vi.useFakeTimers();
    try {
      plane(new TypeError('fetch failed'), json([]));
      const done = listPreviews(base);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(done).resolves.toEqual([]);
      expect(seen).toHaveLength(2);
      expect(vi.mocked(console.warn)).toHaveBeenCalledWith(expect.stringMatching(/network error: fetch failed\); retrying in 1s/));
    } finally {
      vi.useRealTimers();
    }
  });

  it('nudges a stale CLI off a preview answer', async () => {
    onTty();
    plane(json([], 200, STALE));
    await listPreviews(base);
    expect(err.join('\n')).toMatch(/a newer substrat CLI is available/);
  });
});

describe('the version reads behind push', () => {
  it('nextVersion walks every page at 200 and bumps the max release', async () => {
    plane(page([{ version: '0.1.0' }], 'c1'), page([{ version: '0.4.9' }]));
    await expect(nextVersion(CP, HEADER, ['acme/crm'], undefined)).resolves.toBe('0.4.10');
    expect(seen.map((r) => [r.url, r.headers])).toEqual([
      [`${CP}/verticals/acme%2Fcrm/versions?limit=200`, HEADER],
      [`${CP}/verticals/acme%2Fcrm/versions?limit=200&cursor=c1`, HEADER],
    ]);
  });

  it('a refused, unreachable or malformed read falls back to the seed rather than failing the push', async () => {
    plane(new Response('no', { status: 403 }));
    await expect(nextVersion(CP, HEADER, ['s'], '1.2.3')).resolves.toBe('1.2.3');
    plane(new TypeError('fetch failed'));
    await expect(nextVersion(CP, HEADER, ['s'], undefined)).resolves.toBe('0.0.1');
    plane(new Response('<html>', { status: 200 }));
    await expect(nextVersion(CP, HEADER, ['s'], '2.0.0')).resolves.toBe('2.0.0');
  });
});

describe('the source submission', () => {
  const target = { controlPlaneUrl: CP, authHeader: HEADER, slug: 'acme/crm' };
  const source = () => ({ version: '1.0.0', revision: 'a'.repeat(40), allowFork: false, allowUnservedUi: false, allowUnsweptSchedules: false, requireDataLossCheck: false });

  it('POSTs source JSON with the credential map', async () => {
    plane(json({ id: 'v1', admission: 'admitted', deploymentRef: 'r', verticalSlug: 'acme/crm' }));
    const f = source();
    await expect(uploadSource(target, f)).resolves.toMatchObject({ id: 'v1' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: `${CP}/verticals/acme%2Fcrm/deploy`, method: 'POST', headers: { ...HEADER, ...JSON_TYPE } });
    expect(JSON.parse(seen[0]!.body as string)).toEqual(f);
    expect(out[0]).toBe(`submitting source → ${CP}/verticals/acme%2Fcrm/deploy`);
  });

  it('writes a snapshot as the last key and says so, so the platform can stream it on unparsed', async () => {
    const snapshot = { directory: '.', files: [{ path: 'package.json', base64: 'e30=', executable: false }] };
    plane(json({ id: 'v1', admission: 'admitted', deploymentRef: 'r', verticalSlug: 'acme/crm' }), json({ id: 'v2', admission: 'admitted', deploymentRef: 'r', verticalSlug: 'acme/crm' }));
    const { revision: _, ...rest } = source();
    await uploadSource(target, { snapshot, ...rest });
    expect(Object.keys(JSON.parse(seen[0]!.body as string)).at(-1)).toBe('snapshot');
    expect(seen[0]!.headers).toMatchObject({ [SOURCE_SNAPSHOT_HEADER]: SOURCE_SNAPSHOT_LAST });
    await uploadSource(target, source());
    expect(seen[1]!.headers).not.toHaveProperty(SOURCE_SNAPSHOT_HEADER);
  });

  describe('files the builder holds (#4196)', () => {
    // Big enough to be worth an index: a platform package's worth of source, and the app's own file.
    const platform = Buffer.alloc(HELD_INDEX_WORTH_BYTES, 7);
    const platformHash = createHash('sha256').update(platform).digest('hex');
    const snapshot = { directory: '.', files: [
      { path: 'package.json', base64: 'e30=', executable: false },
      { path: 'packages/kernel/src/index.ts', base64: platform.toString('base64'), executable: false },
    ] };
    const { revision: _, ...scalars } = source();
    const submitted = () => ({ ...scalars, snapshot });
    const published = () => json({ id: 'v1', admission: 'admitted', deploymentRef: 'r', verticalSlug: 'acme/crm' });
    const sentFiles = (i: number) => JSON.parse(seen[i]!.body as string).snapshot.files;

    it('names a held file by its hash and sends the rest', async () => {
      plane(json({ id: 'i1', files: [platformHash] }), published());
      await expect(uploadSource(target, submitted())).resolves.toMatchObject({ id: 'v1' });
      expect(seen.map((r) => [r.method, r.url])).toEqual([['GET', `${CP}/source-builds/held-files`], ['POST', `${CP}/verticals/acme%2Fcrm/deploy`]]);
      expect(sentFiles(1)).toEqual([snapshot.files[0], { path: 'packages/kernel/src/index.ts', sha256: platformHash, executable: false }]);
    });

    it('sends every file inline to a platform that lists none, as a CLI before it did', async () => {
      plane(problem(404, 'not found', 'not_found'), published());
      await uploadSource(target, submitted());
      expect(JSON.parse(seen[1]!.body as string)).toEqual(submitted());
    });

    it('sends the tree again inline when the builder no longer holds a file it named, and only then', async () => {
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
      plane(json({ id: 'i1', files: [platformHash] }), problem(422, `command failed: ${HELD_SOURCE_UNRESOLVED} 1 of the 1 files`, 'unprocessable'), published());
      await expect(uploadSource(target, submitted())).resolves.toMatchObject({ id: 'v1' });
      expect(sentFiles(1)[1]).toHaveProperty('sha256');
      expect(JSON.parse(seen[2]!.body as string)).toEqual(submitted());
      plane(json({ id: 'i1', files: [platformHash] }), problem(422, 'install failed', 'unprocessable'));
      await expect(uploadSource(target, submitted())).rejects.toThrow(/install failed/);
      expect(seen).toHaveLength(2);
      warned.mockRestore();
    });
  });

  it('prints the problem document of a refusal, and nudges a stale CLI off it', async () => {
    onTty();
    plane(json({ type: 'about:blank', title: 'Conflict', status: 409, detail: 'fork refused', code: 'conflict', errors: [{ path: 'tenant', message: 'unknown' }] }, 409, STALE));
    await expect(uploadSource(target, source())).rejects.toThrow(
      'platform build failed (409 conflict): fork refused\n  tenant: unknown',
    );
    expect(err.join('\n')).toMatch(/a newer substrat CLI is available/);
  });

  it('a busy builder is waited out with the same body, and named once it never frees (#2795)', async () => {
    vi.useFakeTimers();
    const warned: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...a) => void warned.push(a.join(' ')));
    try {
      const busy = () => problem(409, 'project operation already in progress', 'conflict');
      plane(busy(), json({ id: 'v1', admission: 'admitted', deploymentRef: 'r', verticalSlug: 'acme/crm' }));
      const settled = uploadSource(target, source());
      await vi.runAllTimersAsync();
      await expect(settled).resolves.toMatchObject({ id: 'v1' });
      expect(seen).toHaveLength(2);
      expect(seen[1]!.body).toBe(seen[0]!.body);
      expect(warned.join('\n')).toMatch(/builder is busy.*retrying in 15s \(attempt 2 of 7\)/);

      plane(busy());
      const exhausted = uploadSource(target, source()).catch((e: unknown) => e);
      await vi.runAllTimersAsync();
      expect(String(await exhausted)).toMatch(/platform build failed \(409 conflict\): project operation already in progress/);
      expect(seen).toHaveLength(7);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('an accepted build (#2951)', () => {
    const status = '/verticals/acme%2Fcrm/deploy/b1';
    const accepted = () => json({ buildId: 'b1', slug: 'acme/crm', status }, 202, { 'preference-applied': 'respond-async' });
    const release = { id: 'v1', verticalSlug: 'acme/crm', version: '1.0.0', admission: 'admitted', deploymentRef: 'r', dataLoss: { status: 'passed', authored: 2 }, warnings: ['w'] };
    /** Runs the submission to its end under fake timers, so no poll waits for real. */
    async function settled<T>(run: () => Promise<T>): Promise<T | unknown> {
      vi.useFakeTimers();
      try {
        const result = run().catch((e: unknown) => e);
        await vi.runAllTimersAsync();
        return await result;
      } finally {
        vi.useRealTimers();
      }
    }

    it('is asked for, and followed to the version a waited-for deploy answers', async () => {
      plane(
        accepted(),
        json({ state: 'building', buildId: 'b1' }),
        json({ state: 'publishing', buildId: 'b1' }),
        json({ state: 'publishing', buildId: 'b1' }),
        json({ state: 'published', buildId: 'b1', release }),
      );
      await expect(settled(() => uploadSource(target, source()))).resolves.toEqual(release);
      expect(seen[0]).toMatchObject({ method: 'POST', headers: { ...HEADER, ...JSON_TYPE, prefer: 'respond-async', 'x-substrat-deploy-client': expect.stringMatching(/^cli\/\d+\.\d+\.\d+/) } });
      expect(seen.slice(1).map((r) => [r.method, r.url])).toEqual(Array(4).fill(['GET', `${CP}${status}`]));
      expect(out).toEqual([
        `submitting source → ${CP}/verticals/acme%2Fcrm/deploy`,
        'build b1 accepted; following it until it is published',
        `  if this push stops before then, the build goes on: \`substrat push --follow '${status}'\` picks it up again`,
        'build b1 built; publishing its release',
      ]);
    });

    it('says once that SUBSTRAT_ASYNC_BUILD=0 no longer holds the push open, and still asks for the accepted build', async () => {
      process.env.SUBSTRAT_ASYNC_BUILD = '0';
      try {
        plane(accepted(), json({ state: 'published', buildId: 'b1', release }));
        await settled(() => uploadSource(target, source()));
      } finally {
        delete process.env.SUBSTRAT_ASYNC_BUILD;
      }
      expect(out.filter((l) => l.includes('SUBSTRAT_ASYNC_BUILD'))).toEqual([expect.stringContaining('this CLI no longer does')]);
      expect(seen[0]!.headers).toHaveProperty('prefer', 'respond-async');
    });

    it('says what the platform answered when a push is refused for waiting (426)', async () => {
      plane(json({ type: 'about:blank', title: 'Upgrade Required', status: 426, detail: 'this push asked to wait on the platform build, which is no longer served' }, 426));
      await expect(uploadSource(target, source())).rejects.toThrow(/no longer served/);
    });

    it('reads a platform that builds while it waits as it always has', async () => {
      plane(json({ id: 'v1', admission: 'admitted', deploymentRef: 'r', verticalSlug: 'acme/crm', dataLoss: { status: 'passed', authored: 0 } }, 201));
      await expect(uploadSource(target, source())).resolves.toMatchObject({ id: 'v1' });
      expect(seen).toHaveLength(1);
    });

    it('fails with the build\'s own sentence, and names a build the platform does not hold', async () => {
      plane(accepted(), json({ state: 'failed', buildId: 'b1', detail: 'install failed (build b1)' }));
      expect(String(await settled(() => uploadSource(target, source())))).toBe('Error: platform build failed: install failed (build b1)');
      plane(accepted(), problem(404, 'no such build', 'not_found'));
      expect(String(await settled(() => uploadSource(target, source())))).toMatch(/reading build b1 failed \(404 not_found\): no such build$/);
      // The push's own login ran out: the build goes on, and is picked up once logged in again.
      plane(accepted(), problem(401, 'authentication required', 'unauthenticated'));
      expect(String(await settled(() => uploadSource(target, source())))).toMatch(/reading build b1 failed \(401[^]*; the build goes on, and `substrat push --follow/);
    });

    it('reads past a network failure or a 5xx, and stops after ten in a row', async () => {
      plane(accepted(), new TypeError('fetch failed'), problem(503, 'busy', 'unavailable'), json({ state: 'published', buildId: 'b1', release: { ...release, dataLoss: undefined } }));
      // A builder that kept no data-loss check is reported as such, never as passed.
      await expect(settled(() => uploadSource(target, source()))).resolves.toMatchObject({ id: 'v1', dataLoss: { status: 'skipped' } });
      plane(accepted(), problem(502, 'down', 'upstream'));
      expect(String(await settled(() => uploadSource(target, source())))).toMatch(
        /reading build b1 failed \(502[^]*; the build goes on, and `substrat push --follow '\/verticals\/acme%2Fcrm\/deploy\/b1'` picks it up again$/,
      );
      expect(seen).toHaveLength(11);
    });

    it('names the whole progress route to resume by, the workspace a staff one names included', async () => {
      const staff = '/verticals/acme%2Fcrm/deploy/b1?tenantId=T1';
      plane(json({ buildId: 'b1', slug: 'acme/crm', status: staff }, 202), new TypeError('fetch failed'));
      expect(String(await settled(() => uploadSource(target, source())))).toMatch(
        new RegExp(`reading build b1 failed: fetch failed; the build goes on, and \`substrat push --follow '${staff.replace(/[?]/g, '\\?')}'\` picks it up again$`),
      );
      expect(out[2]).toBe(`  if this push stops before then, the build goes on: \`substrat push --follow '${staff}'\` picks it up again`);
    });

    it('--follow picks a build up by its id in the app, or by the route a push printed, and submits nothing', async () => {
      plane(json({ state: 'publishing', buildId: 'b1' }), json({ state: 'published', buildId: 'b1', release }));
      const at = { controlPlaneUrl: CP, authHeader: HEADER };
      await expect(settled(() => followSourceBuild(at, followTarget('b1', 'crm')))).resolves.toEqual(release);
      expect(seen.map((r) => [r.method, r.url])).toEqual(Array(2).fill(['GET', `${CP}/verticals/crm/deploy/b1`]));

      const staff = '/verticals/acme%2Fcrm/deploy/b%201?tenantId=T1';
      expect(followTarget(staff, '')).toEqual({ buildId: 'b 1', status: staff });
      plane(json({ state: 'failed', buildId: 'b 1', detail: 'install failed (build b 1)' }));
      expect(String(await settled(() => followSourceBuild(at, followTarget(staff, ''))))).toBe('Error: platform build failed: install failed (build b 1)');
      expect(seen.map((r) => r.url)).toEqual([`${CP}${staff}`]);

      for (const ref of ['/verticals/crm/deploy', '/elsewhere/b1', 'b1?x=1', '  ']) expect(() => followTarget(ref, 'crm')).toThrow(/--follow takes a build id/);
      expect(() => followTarget('b1', '')).toThrow(/no --slug given/);
    });
  });

  it('a network failure is the error fetch threw; a web page names the likely fix', async () => {
    const boom = new TypeError('fetch failed');
    plane(boom);
    await expect(uploadSource(target, source())).rejects.toBe(boom);
    plane(new Response('<html>', { status: 200 }));
    await expect(uploadSource(target, source())).rejects.toThrow(/got HTML, not JSON/);
  });
});
