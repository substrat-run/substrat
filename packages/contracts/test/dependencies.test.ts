/**
 * Target §3's one dependency, first slice: `substrat.dependencies` folds into the declarations
 * that run today (`calls`, `people`), and a pushed manifest's record of it names
 * nothing those fields do not.
 */
import { describe, expect, it } from 'vitest';
import { appContractsOfManifestJson, appDependenciesOfManifestJson, deployManifest, foldDependencies, pushedDependencyProblems } from '../src/index.js';

describe('foldDependencies', () => {
  it('leaves an app that declares none exactly as it was', () => {
    const input = { calls: ['crm'], people: { master: 'crm' } };
    expect(foldDependencies(input)).toEqual({ dependencies: undefined, ...input, problems: [] });
  });

  // The reference pair: Notes takes its people from Todo.
  it('folds each entry into the declaration it stands for, after what is already declared', () => {
    const folded = foldDependencies({
      calls: ['billing'],
      dependencies: [{ app: 'todo', people: { ttlSeconds: 30 } }, { app: 'billing' }],
    });
    expect(folded).toMatchObject({
      calls: ['billing', 'todo'],
      people: { master: 'todo', ttlSeconds: 30 },
      problems: [],
    });
    // The same people declared in both places agree, so both spellings may stand together.
    expect(foldDependencies({ people: { master: 'todo', ttlSeconds: 300 }, dependencies: [{ app: 'todo', people: {} }] }).problems).toEqual([]);
  });

  it.each([
    ['a second master', [{ app: 'todo', people: {} }, { app: 'crm', people: {} }], undefined, /one master/],
    ['an app named twice', [{ app: 'todo' }, { app: 'todo' }], undefined, /more than once/],
    ['a kept time above 300 seconds', [{ app: 'todo', people: { ttlSeconds: 600 } }], undefined, /300 seconds/],
    ['an unknown property', [{ app: 'todo', peers: [] }], undefined, /peers/],
    ['a contract named for two apps', [{ app: 'todo', uses: ['@todo/lists@1'] }, { app: 'crm', uses: ['@todo/lists@1'] }], undefined, /named twice, for 'todo' and 'crm'/],
    ['a contract named twice for one app', [{ app: 'todo', uses: ['@todo/lists@1', '@todo/lists@1'] }], undefined, /named twice/],
    ['a name that is not a contract', [{ app: 'todo', uses: ['todo/list-items'] }], undefined, /not a contract name/],
    ['an entry that names no contract', [{ app: 'todo', uses: [] }], undefined, /uses/],
    // provides and requires name no other app: they are app-contracts' offers and uses, not a pair.
    ['an entry naming no app', [{ capability: 'oidc-issuer' }], undefined, /app/],
    ['a people declaration that disagrees', [{ app: 'todo', people: { ttlSeconds: 30 } }], { master: 'todo' }, /says otherwise/],
  ])('refuses %s', (_, dependencies, people, problem) => {
    const folded = foldDependencies({ dependencies, people });
    expect(folded.problems.join('\n')).toMatch(problem);
  });

  // package.json is raw JSON: a string spread into a list would allow one app per character.
  it.each([
    ['a calls that is not a list', 'crm', [{ app: 'todo' }], /substrat\.calls/],
    ['33 apps between calls and the dependencies', Array.from({ length: 32 }, (_, i) => `app-${i}`), [{ app: 'todo' }], /33 apps/],
  ])('refuses %s', (_, calls, dependencies, problem) => {
    const folded = foldDependencies({ calls, dependencies });
    expect(folded.problems.join('\n')).toMatch(problem);
  });
});

// D-89 Q2: the entry per app carries its uses. It is a record: nothing that runs reads it.
it('folds an entry that names its contracts into exactly what the entry folds into without them', () => {
  const plain = [{ app: 'todo', people: { ttlSeconds: 30 } }];
  const named = [{ ...plain[0]!, uses: ['@substrat/identity.person@1', '@todo/lists@1'] }];
  const { dependencies, ...folded } = foldDependencies({ dependencies: named });
  const { dependencies: _, ...without } = foldDependencies({ dependencies: plain });
  expect(dependencies).toEqual(named);
  expect(folded).toEqual(without);
  expect(appDependenciesOfManifestJson(JSON.stringify({ dependencies: named }))).toEqual(
    appDependenciesOfManifestJson(JSON.stringify({ dependencies: plain })),
  );
});

describe('pushedDependencyProblems', () => {
  const manifest = {
    version: '1.0.0',
    entry: 'index.js',
    compatibilityDate: '2026-07-01',
    registry: { permissions: [], roles: [], entityGrants: [] },
    digests: { manifest: 'm', permission: 'p', migration: 'g' },
  };

  it('passes a folded manifest and names each field a hand-made one leaves out', () => {
    const dependencies = [{ app: 'todo', people: { ttlSeconds: 30 } }, { app: 'billing' }];
    const folded = foldDependencies({ dependencies });
    const good = deployManifest.parse({ ...manifest, dependencies, calls: folded.calls, people: folded.people });
    expect(pushedDependencyProblems(good)).toEqual([]);
    expect(pushedDependencyProblems(deployManifest.parse({ ...manifest, dependencies, calls: ['billing'], people: { master: 'todo' } }))).toEqual([
      "app 'todo' is not in calls",
      "app 'todo' takes this app's people, and people says otherwise",
    ]);
  });

  it.each([
    ['a model using another contract', { uses: { '@todo/lists@1': {} } }],
    ['a model using none', {}],
    ['no model', undefined],
  ])('names a contract the app does not use: %s', (_, model) => {
    const dependencies = [{ app: 'todo', uses: ['@todo/items@1'] }];
    expect(pushedDependencyProblems({ dependencies, calls: ['todo'], model })).toEqual([expect.stringMatching(/'todo' names @todo\/items@1, which this app's model does not use/)]);
  });
});

describe('appDependenciesOfManifestJson (D-89: the one reader)', () => {
  it.each([
    ['the old spellings', { calls: ['todo', 'billing'], people: { master: 'todo', ttlSeconds: 30 } }],
    ['the dependency alone', { dependencies: [{ app: 'todo', people: { ttlSeconds: 30 } }, { app: 'billing' }] }],
    ['both, folded as a push folds them', { calls: ['todo'], dependencies: [{ app: 'todo', people: { ttlSeconds: 30 } }, { app: 'billing' }], people: { master: 'todo', ttlSeconds: 30 } }],
  ])('reads one answer from %s', (_, declared) => {
    const read = appDependenciesOfManifestJson(JSON.stringify(declared));
    expect(read?.calls).toEqual(['todo', 'billing']);
    expect(read?.people).toEqual({ master: 'todo', ttlSeconds: 30 });
  });

  it('reads what a version consumes, who may act for a person, and what it needs, and calls null when it declares none', () => {
    const read = appDependenciesOfManifestJson(
      JSON.stringify({
        requires: ['oidc-issuer', 'scrive'],
        registry: {
          imports: [{ from: 'todo', type: 'todo.item-added', schemaVersion: 1, declaredBy: ['notes'] }],
          delegations: [{ actor: 'helper', permissions: ['item:read'], declaredBy: ['notes'] }, { actor: 'helper' }],
        },
      }),
    );
    expect(read).toEqual({
      calls: null,
      people: null,
      consumes: { kind: 'imports', rows: [{ from: 'todo', type: 'todo.item-added', schemaVersion: 1 }] },
      delegations: { kind: 'unreadable', reason: "a row of the manifest's registry.delegations is malformed" },
      needs: ['oidc-issuer', 'scrive'],
    });
    expect(appDependenciesOfManifestJson('{')).toBeNull();
  });
});

describe('appContractsOfManifestJson: the app each named use is bound with (D-89 Q2)', () => {
  const use = { operations: { read: { input: { type: 'object' }, output: { type: 'object' } } } };
  it('reads the app an entry names each used contract under, and nothing the model does not use', () => {
    const read = (dependencies: unknown) =>
      appContractsOfManifestJson(JSON.stringify({ dependencies, model: { uses: { '@todo/lists@1': use, '@acme/tags@1': use } } }))?.usedWith;
    expect(read([{ app: 'todo', uses: ['@todo/lists@1', '@acme/unused@1'] }, { app: 'acme' }])).toEqual({ '@todo/lists@1': 'todo' });
    // An app that names no contract, or writes no dependencies, has no entry here: its uses bind as before.
    expect(read([{ app: 'todo' }])).toBeUndefined();
    expect(read(undefined)).toBeUndefined();
  });
});
