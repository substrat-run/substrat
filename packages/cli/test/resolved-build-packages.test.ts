import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolvedBuildPackages } from '../src/push.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function project(installed: Record<string, string>, range: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'resolved-packages-'));
  dirs.push(root);
  mkdir(join(root, 'app'));
  writeFileSync(join(root, 'app', 'package.json'), JSON.stringify({ name: 'app', dependencies: range }));
  for (const [name, version] of Object.entries(installed)) {
    mkdir(join(root, 'node_modules', name));
    writeFileSync(join(root, 'node_modules', name, 'package.json'), JSON.stringify({ name, version }));
  }
  return join(root, 'app');
}
const mkdir = (p: string) => mkdirSync(p, { recursive: true });

describe('resolvedBuildPackages', () => {
  it('reads the installed version, not the range, from a parent node_modules, and leaves out what is not installed', () => {
    const dir = project({ '@substrat-run/kernel': '0.3.4' }, { '@substrat-run/kernel': '^0.3.0', '@substrat-run/contracts': '^0.3.0' });
    expect(resolvedBuildPackages(dir)).toEqual([{ name: '@substrat-run/kernel', version: '0.3.4' }]);
  });

  it('finds a package the project does not link through the package that imports it, the way pnpm lays them out', () => {
    const dir = project({}, {});
    const root = join(dir, '..');
    const store = join(root, 'store', 'host', 'node_modules', '@substrat-run');
    mkdir(join(store, 'vertical-host'));
    writeFileSync(join(store, 'vertical-host', 'package.json'), JSON.stringify({ name: '@substrat-run/vertical-host', version: '0.5.0' }));
    mkdir(join(store, 'contracts'));
    writeFileSync(join(store, 'contracts', 'package.json'), JSON.stringify({ name: '@substrat-run/contracts', version: '0.5.1' }));
    mkdir(join(dir, 'node_modules', '@substrat-run'));
    symlinkSync(join(store, 'vertical-host'), join(dir, 'node_modules', '@substrat-run', 'vertical-host'));
    expect(resolvedBuildPackages(dir)).toEqual([
      { name: '@substrat-run/vertical-host', version: '0.5.0' },
      { name: '@substrat-run/contracts', version: '0.5.1' },
    ]);
  });
});
