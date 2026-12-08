/**
 * Target §3's one dependency, first slice: `substrat.dependencies` folds into the declarations
 * that run today (`calls`, `people`), and a pushed manifest's record of it names
 * nothing those fields do not.
 */
import { describe, expect, it } from 'vitest';
import { deployManifest, foldDependencies, pushedDependencyProblems } from '../src/index.js';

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
});
