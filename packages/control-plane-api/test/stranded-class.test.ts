import { describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import { strandedClassOf } from '../src/scope-copy-cleanup.js';

/**
 * #5537: the storage class a stranded entry records is the one the version on that script binds `SCOPE` to, from the
 * version's stored manifest. The version is found through the serving records or the per-version script's name.
 */
describe('the storage class of a stranded script', () => {
  const actor = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const sid = scopeId.parse(ulid());
  const [serving, earlier, environment, archived] = [ulid(), ulid(), ulid(), ulid()];
  const manifest = (scopeClass: string | null) => JSON.stringify({
    bindings: [
      { type: 'durable_object_namespace', name: 'OTHER', class_name: 'OtherDO' },
      ...(scopeClass ? [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: scopeClass }] : []),
    ],
  });
  const manifests: Record<string, string | null> = {
    [serving]: manifest('ScopeDO'), [earlier]: manifest('ScopeV1'), [environment]: manifest('ScopeEnv'), [archived]: manifest(null),
  };
  const admin = (fail?: 'scope') => ({
    getScopeRecord: async () => {
      if (fail === 'scope') throw new Error('directory down');
      return { vertical: 'crm' };
    },
    verticalServing: async () => ({ ref: 'crm', versionId: serving, earlier: [{ ref: 'crm_m1', versionId: earlier }] }),
    listEnvironments: async () => [{ serving: { ref: 'crm_e01', versionId: environment } }],
    getVersion: async (_a: unknown, id: string) => (id === archived ? { id, deploymentRef: `crm-${id.toLowerCase()}` } : undefined),
    versionManifest: async (_a: unknown, _s: string, id: string) => manifests[id] ?? null,
  }) as unknown as HostAdmin;

  it('reads the class from the version each kind of script names, and answers null where none is found or a read fails', async () => {
    const classOf = (ref: string, a = admin()) => strandedClassOf(a, actor, t, sid, ref);
    expect(await classOf('crm')).toBe('ScopeDO');
    expect(await classOf('crm_m1')).toBe('ScopeV1');
    expect(await classOf('crm_e01')).toBe('ScopeEnv');
    // A per-version script whose manifest binds no SCOPE, and a script no record names.
    expect(await classOf(`crm-${archived.toLowerCase()}`)).toBeNull();
    expect(await classOf(`crm-${ulid().toLowerCase()}`)).toBeNull();
    expect(await classOf('crm', admin('scope'))).toBeNull();
  });
});
