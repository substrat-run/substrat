import { env as ambientEnv } from 'cloudflare:workers';
import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { permMod } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/** A region that offers no file store says so in its own words when files are asked for (#4648). */
describe('files in a region that offers none', () => {
  beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

  it('refuses with the region’s reason, where without the value the host names the missing binding', async () => {
    const staff = platformActorId.parse(ulid());
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, attachmentBuckets: () => null });
    host.registerModule(permMod);
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    await host.admin.grantEntitlement(staff, t, 'perm');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'docs' });
    await host.admin.activateScope(staff, t, s);
    const who = principalId.parse(ulid());

    await expect(host.attachments(who, t, s)).rejects.toThrow(/no attachment bucket resolved/);
    const ambient = ambientEnv as unknown as Record<string, unknown>;
    ambient.SUBSTRAT_REGION_UNAVAILABLE = 'ai,files,mail,telemetry';
    try {
      await expect(host.attachments(who, t, s)).rejects.toMatchObject({
        code: 'unavailable',
        extensions: { reason: 'region_does_not_offer_files' },
      });
    } finally {
      delete ambient.SUBSTRAT_REGION_UNAVAILABLE;
    }
  });
});
