/**
 * Every entity check start DECLARES, driven against the handler that serves it.
 *
 * Three operations declare one: `start/utkast` and `start/andra-mitt-utkast` on a claimed draft,
 * and `start/radera-dialog` on a dialog. `entityCheckConformanceSuite` generates, for each, the
 * pair that tells an entity check from a node check: granted on A, A is not denied; granted on A,
 * B is.
 *
 * The probe is **Bo**, a signed-in person who has claimed nothing: he holds no key on any draft
 * or dialog until this suite grants one, one entity at a time. The drafts and dialogs are made the
 * way a visitor makes them, through `start/starta` as the visitor service account.
 *
 * One relaxation, and only here: `start:rensa` is reserved to the schedules' system principal
 * (`holder: 'system'`), and the kernel refuses to grant a reserved key to anyone, so the probe
 * could never hold it on one dialog. This host registers the same module with that one key's
 * reservation dropped from its declaration. The handler and its `ctx.check` are untouched, and
 * the check is what this suite measures. That the key cannot be granted is the kernel's to prove,
 * in its own reserved-key suites.
 */
import { afterAll, beforeAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { permissionKey, platformActorId, type EntityRef, type PrincipalId } from '@substrat-run/contracts';
import { entityCheckConformanceSuite } from '@substrat-run/contract-tests';
import { ulid, type ModuleRegistration } from '@substrat-run/kernel';
import type { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { conformance } from './conformance.js';
import { startModule } from '../src/module.js';
import { buildStartHost, seedStart, type StartWorld } from '../src/seed.js';

/** The start module, with `start:rensa` no longer reserved, so a probe can be granted it on one dialog. */
const probeable: ModuleRegistration = {
  ...startModule,
  manifest: {
    ...startModule.manifest,
    permissions: startModule.manifest.permissions.map((p) =>
      p.key === 'start:rensa' ? { key: p.key, description: p.description } : p,
    ),
  },
};

/** A fresh address per entity, so no visitor reaches the per-visitor limit. */
let visitor = 0;
let dir: string;
let host: SqliteScopeHost;
let world: StartWorld;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'start-entity-checks-'));
  host = buildStartHost(dir, [probeable]);
  world = await seedStart(host);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

entityCheckConformanceSuite(
  conformance.subject,
  conformance.operations,
  async () => ({
    async createEntity(entityType: string) {
      const at = world.substrat;
      const besokare = await host.getScope(at.services.besokare, at.tenantId, at.scopeId);
      const d = await besokare.invoke<{ id: string; utkast_id: string }>('start/starta', {
        sprak: 'sv',
        besokare: `192.0.2.${++visitor}`,
      });
      if (entityType === 'utkast') return d.utkast_id;
      if (entityType === 'dialog') return d.id;
      throw new Error(`no factory for '${entityType}'`);
    },

    async grantOnEntity(permission: string, entity: EntityRef) {
      // The ADMIN grant, not `start/ta-over`: setting the case up through the vertical's own claim
      // would make the read prove only that it agrees with the claim.
      const at = world.substrat;
      await host.admin.grant(platformActorId.parse(ulid()), {
        principalId: world.bo,
        permission: permissionKey.parse(permission),
        node: { tenantId: at.tenantId, scopeId: at.scopeId },
        entity,
        grantedBy: world.stina as PrincipalId,
      });
    },

    async invoke(operation: string, input: Record<string, unknown>) {
      const at = world.substrat;
      const bo = await host.getScope(world.bo, at.tenantId, at.scopeId);
      return bo.invoke(operation, input);
    },
  }),
  conformance,
);
