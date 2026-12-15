/**
 * D-89 Q3: a use says whom a call through it is made as, and whether a person's data reaches the
 * app through it. The defaults (as the app, without personal data) are not written into the model,
 * so a model declaring neither is the model it was, and only a widened use moves the permission
 * digest; PERMISSIONS.md renders every use, defaults written out.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { appContractsOf, usesDeclaredBy } from '../src/operations.js';
import { appContractsOfManifestJson } from '../src/app-contracts.js';
import { buildPermissionRegistry, pushedPermissionRegistry, type PermissionsInput } from '../src/deploy.js';
import { moduleManifest } from '../src/manifest.js';

const DESK = '@acme/desk.ticket@1';
const PEOPLE = '@acme/people.person@1';
const open = { operations: { open: { input: z.object({ title: z.string() }), output: z.object({ id: z.string() }) } } };

describe('a use as whom, and with what (D-89 Q3)', () => {
  it('writes only what is not the default into the model, and every use, defaults written out, into the module', () => {
    const contracts = appContractsOf({}, { uses: { [DESK]: open, [PEOPLE]: { ...open, as: 'person', personalData: true } } });
    // As a stored manifest's model is read back (the directory's reader).
    const read = appContractsOfManifestJson(JSON.stringify({ model: contracts }))!;
    expect(read.uses?.[DESK]).not.toHaveProperty('as');
    expect(read.uses?.[DESK]).not.toHaveProperty('personalData');
    expect(read.uses?.[PEOPLE]).toMatchObject({ as: 'person', personalData: true });
    expect(usesDeclaredBy(contracts)).toEqual({
      uses: [
        { contract: DESK, as: 'app', personalData: false },
        { contract: PEOPLE, as: 'person', personalData: true },
      ],
    });
  });

  it.each([
    ['a contract not in its canonical spelling', [{ contract: 'desk.ticket@1', as: 'app', personalData: false }], /not a contract name in its canonical/],
    ['a contract used twice', [{ contract: DESK, as: 'app', personalData: false }, { contract: DESK, as: 'person', personalData: false }], /uses @acme\/desk.ticket@1 more than once/],
  ])('refuses a module manifest with %s', (_, uses, message) => {
    const parsed = moduleManifest.safeParse({
      id: '@acme/notes',
      version: '0.1.0',
      kernelContract: '^0.1.0',
      permissions: [{ key: 'notes:read', description: 'read' }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: 'm', compatibleFrom: '0.0.0' },
      attachmentTargets: [],
      entitlementKey: 'x',
      uses,
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => i.message).join('\n')).toMatch(message);
  });

  it('carries only the widened uses in the registry, merged across modules, so a vertical widening none keeps its digest', () => {
    const surface = (uses: { contract: string; as: 'app' | 'person'; personalData: boolean }[][]): PermissionsInput =>
      ({
        modules: uses.map((u, i) => ({
          manifest: { id: `@fixture/m${i}`, permissions: i === 0 ? [{ key: 'notes:read', description: 'Read' }] : [], uses: u },
        })),
        roles: [{ key: 'owner', permissions: ['notes:read'], source: 'vertical' }],
      }) as never;
    expect('uses' in buildPermissionRegistry(surface([[{ contract: DESK, as: 'app', personalData: false }]]))).toBe(false);
    const reg = buildPermissionRegistry(
      surface([
        [{ contract: PEOPLE, as: 'person', personalData: false }, { contract: DESK, as: 'app', personalData: false }],
        [{ contract: PEOPLE, as: 'app', personalData: true }],
      ]),
    );
    expect(reg.uses).toEqual([{ contract: PEOPLE, as: 'person', personalData: true }]);
    expect(pushedPermissionRegistry.parse(reg).uses).toEqual(reg.uses);
  });
});
