/**
 * D-78, K-68 step 3d: the comparison's report names an owner as it stores it, `registry` or
 * `tenant:<tenant id>`. A bare tenant id would match no row and read as "not compared", so it is refused.
 */
import { SELF } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { DEV_ACTOR_HEADER } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';

it('refuses an owner that is not "registry" or "tenant:<tenant id>", and names the form for a bare tenant id', async () => {
  const staff = { [DEV_ACTOR_HEADER]: ulid() };
  const tenant = ulid();
  const read = (owner: string) => SELF.fetch(`https://cp.test/api/directory-split/verify?owner=${encodeURIComponent(owner)}`, { headers: staff });

  const bare = await read(tenant);
  expect(bare.status).toBe(400);
  expect(await bare.text()).toContain(`owner=tenant:${tenant}`);
  for (const owner of ['tenant:', 'tenant:zz', 'team:x']) expect((await read(owner)).status).toBe(400);
  for (const owner of ['registry', `tenant:${tenant}`]) expect((await read(owner)).status).toBe(200);
});
