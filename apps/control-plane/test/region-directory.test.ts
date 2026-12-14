import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { jwtDecrypt } from 'jose';
import { fleetDirectory, fleetDirectoryKey, platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import { publishRegionDirectories } from '../src/region-directory.js';

declare const __REGION_DDL__: string;

it('publishes only placed apps to their own region, rechecking rebound names and withdrawing inactive routes', async () => {
  const db = env.AUTH_DB;
  const actor = platformActorId.parse(ulid());
  const west = tenantId.parse(ulid());
  const east = tenantId.parse(ulid());
  const scope = scopeId.parse(ulid());
  const secrets: Record<string, string> = {};
  await db.batch(__REGION_DDL__.split(';').filter(sql => sql.trim()).map(sql => db.prepare(sql)));
  for (const [region, tenant] of [['west', west], ['east', east]] as const) {
    const ref = 'REGION_' + region.toUpperCase() + '_PLATFORM_SECRET';
    secrets[ref] = crypto.randomUUID();
    await db.batch([
      db.prepare(`INSERT INTO fleet_regions (id, provider, zone, bucket, bucket_region, endpoint,
        base_domain, bucket_key_ref, platform_secret_ref, added_by) VALUES (?, 'test', 'eu', ?, 'eu', 'https://storage.example.test', ?, ?, ?, ?)`)
        .bind(region, region, region + '.example.test', region + '_KEY', ref, actor),
      db.prepare('INSERT INTO fleet_tenant_regions (tenant_id, region_id, added_by) VALUES (?, ?, ?)').bind(tenant, region, actor),
      db.prepare("INSERT INTO fleet_app_placements (tenant_id, vertical_slug, added_by) VALUES (?, 'todo', ?)").bind(tenant, actor),
    ]);
  }
  let active = true;
  const admin = {
    listHostnames: (_actor: string, filter: { tenantId: string; verticalSlug: string }) =>
      (filter.tenantId === west ? ['west', 'rebound', 'unplaced'] : ['east']).map(hostname => ({ hostname, scopeId: scope })),
    resolveHostname: (hostname: string) => active ? {
      tenantId: hostname === 'west' || hostname === 'unplaced' ? west : east, scopeId: scope,
      verticalSlug: hostname === 'unplaced' ? 'shop' : 'todo', surface: 'app', region: null,
      primary: true, hostnames: [hostname, 'rebound', 'unplaced'], deploymentRef: 'serving', servingHeldUntil: '2030-01-01T00:00:00.000Z',
    } : undefined,
    getScopeRecord: () => ({ status: 'active', vertical: 'todo', servingRef: 'serving', verticalVersionId: 'old' }),
    verticalServing: () => ({ ref: 'serving', versionId: 'current' }),
  } as unknown as HostAdmin;
  const sent = new Map<string, string>();
  const publish = () => publishRegionDirectories(db, admin, actor, secrets, async (url, init) => {
    sent.set(String(url), String(init?.body));
    return new Response(null, { status: 204 });
  });
  const read = async (id: string) => {
    const token = sent.get('https://control.' + id + '.example.test/internal/region-directory')!;
    const key = await fleetDirectoryKey(id, secrets['REGION_' + id.toUpperCase() + '_PLATFORM_SECRET']!);
    return fleetDirectory.parse((await jwtDecrypt(token, key, { audience: id })).payload.directory).entries;
  };
  await publish();
  for (const [id, tenant] of [['west', west], ['east', east]] as const) {
    expect(await read(id)).toMatchObject([{ hostname: id, release: 'current', target: {
      tenantId: tenant, hostnames: [id], verticalSlug: 'todo', deploymentRef: 'serving', servingHeldUntil: '2030-01-01T00:00:00.000Z',
    } }]);
  }
  active = false;
  await publish();
  expect(await read('west')).toEqual([]);
});
