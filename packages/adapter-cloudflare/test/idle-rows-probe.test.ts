import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { moduleId, permissionKey, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { scheduleMod } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from './test-host.js';
import { warmDurableObject, warmSwitchHolds } from './do-warmup.js';
import { SCOPE_SWEEPER_NAME } from '../src/scope-sweeper-do.js';
import { countRowsWritten } from '../../../tools/vitest/rows-written.js';

const sweeper = () => env.SCOPE_SWEEPER.get(env.SCOPE_SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as DurableObjectStub & { noteScope(t: unknown, s: unknown): Promise<unknown>; sweepNow(): Promise<unknown> };
const READ = permissionKey.parse('perm:read');
const owner = principalId.parse(ulid());
const N = 20;
const scopes = Array.from({ length: N }, () => ({ t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) }));

beforeAll(async () => {
  await warmDurableObject(() => runInDurableObject(sweeper(), (_i, state) => state.storage.getAlarm()));
  await warmSwitchHolds(env.LOCAL_SWEEP_SCOPE);
  const h = new CloudflareScopeHost({ scope: env.LOCAL_SWEEP_SCOPE, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  h.registerModule(scheduleMod);
  for (const { t, s } of scopes) {
    await h.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: [{ key: 'office-admin', permissions: [READ], source: 'vertical' }], ownerRoleKey: 'office-admin' });
    await sweeper().noteScope(t, s);
  }
}, 120000);

it('probe', async () => {
  let storage!: { sql: SqlStorage; put: unknown };
  await runInDurableObject(sweeper(), async (_i, state) => { storage = state.storage as never; });
  const out: string[] = [];
  for (const pass of [1, 2, 3, 4]) {
    const c = countRowsWritten(() => storage);
    await sweeper().sweepNow();
    out.push(`PROBE scope-sweeper pass ${pass} (${N} scopes)\n` + JSON.stringify(c.total(), null, 1) + '\n' + c.statements(10).map((x) => `${x.rows}\t${x.table}\t${x.sql}`).join('\n'));
    c.stop();
  }
  for (const round of [1, 2]) {
    const c = countRowsWritten(() => storage);
    const armed: string[] = [];
    for (const { s } of scopes) {
      const stub = env.LOCAL_SWEEP_SCOPE.get(env.LOCAL_SWEEP_SCOPE.idFromName(s));
      const at = await runInDurableObject(stub, (_i, st) => st.storage.getAlarm());
      armed.push(String(at !== null));
      await runDurableObjectAlarm(stub);
    }
    out.push(`PROBE scope alarm round ${round}: armed=${armed.filter((a) => a === 'true').length}/${N}\n` + JSON.stringify(c.total(), null, 1) + '\n' + c.statements(8).map((x) => `${x.rows}\t${x.table}\t${x.sql}`).join('\n'));
    c.stop();
  }
  throw new Error('\n'+out.join('\n'));
}, 120000);
