import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HELD_SOURCE_UNRESOLVED } from '@substrat-run/contracts';
import { push } from '../src/push.js';
import { collectSourceSnapshot, uploadedPaths } from '../src/source-snapshot.js';

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function project() {
  const dir = mkdtempSync(join(tmpdir(), 'source-snapshot-'));
  roots.push(dir);
  writeFileSync(join(dir, 'package.json'), '{"name":"acme"}');
  execFileSync('git', ['init', '-q', dir]);
  return dir;
}
function workspace() {
  const dir = project();
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages: [apps/*, packages/*]\n');
  for (const pkg of ['apps/demo', 'packages/domain']) {
    mkdirSync(join(dir, pkg, 'test'), { recursive: true });
    mkdirSync(join(dir, pkg, 'src'), { recursive: true });
    writeFileSync(join(dir, pkg, 'test/a.test.ts'), '');
    writeFileSync(join(dir, pkg, 'src/index.ts'), '');
    writeFileSync(join(dir, pkg, 'CHANGELOG.md'), '');
  }
  writeFileSync(join(dir, 'apps/demo/package.json'), '{"name":"demo","dependencies":{"domain":"workspace:*"}}');
  writeFileSync(join(dir, 'packages/domain/package.json'), '{"name":"domain"}');
  return dir;
}

describe('source submission', () => {
  it('captures the working tree, untracked files, binary content and executable modes while excluding credentials and outputs', () => {
    const dir = project();
    writeFileSync(join(dir, 'app.ts'), 'old');
    writeFileSync(join(dir, 'deleted.ts'), 'deleted');
    execFileSync('git', ['-C', dir, 'add', '.']);
    writeFileSync(join(dir, 'app.ts'), 'uncommitted');
    rmSync(join(dir, 'deleted.ts'));
    writeFileSync(join(dir, 'image.bin'), new Uint8Array([0, 255, 10]));
    writeFileSync(join(dir, 'run.sh'), '#!/bin/sh\n');
    chmodSync(join(dir, 'run.sh'), 0o755);
    execFileSync('git', ['-C', dir, 'add', 'run.sh']);
    execFileSync('git', ['-C', dir, 'update-index', '--chmod=+x', 'run.sh']);
    writeFileSync(join(dir, '.gitignore'), 'ignored.txt\n');
    for (const name of ['.env', '.env.production', '.dev.vars', '.npmrc', 'ignored.txt']) writeFileSync(join(dir, name), 'secret');
    mkdirSync(join(dir, 'dist'));
    writeFileSync(join(dir, 'dist/app.js'), 'built');
    const snapshot = collectSourceSnapshot(dir);
    const files = new Map(snapshot.files.map((f) => [f.path, f]));
    expect(Buffer.from(files.get('app.ts')!.base64!, 'base64').toString()).toBe('uncommitted');
    expect([...Buffer.from(files.get('image.bin')!.base64!, 'base64')]).toEqual([0, 255, 10]);
    expect(files.get('run.sh')!.executable).toBe(true);
    expect([...files.keys()].sort()).toEqual(['.gitignore', 'app.ts', 'image.bin', 'package.json', 'run.sh']);
  });

  it('includes the workspace around a monorepo app so local package dependencies can build, without their tests or changelogs', () => {
    const dir = workspace();
    const snapshot = collectSourceSnapshot(join(dir, 'apps/demo'));
    expect(snapshot.directory).toBe('apps/demo');
    expect(snapshot.files.map((f) => f.path).filter((p) => p.includes('/')).sort()).toEqual([
      'apps/demo/CHANGELOG.md', 'apps/demo/package.json', 'apps/demo/src/index.ts', 'apps/demo/test/a.test.ts',
      'packages/domain/package.json', 'packages/domain/src/index.ts',
    ]);
  });

  describe('an app inside a pnpm workspace that does not list it (#4433)', () => {
    /** `extra/app` matches no `packages` glob; the root declares `rootDeps`. */
    const unlisted = (rootDeps: Record<string, string>) => {
      const dir = workspace();
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'acme', devDependencies: rootDeps }));
      mkdirSync(join(dir, 'extra/app'), { recursive: true });
      writeFileSync(join(dir, 'extra/app/package.json'), JSON.stringify({ name: 'stray', dependencies: { vite: '^5.0.0' }, devDependencies: { typescript: '^5.0.0' } }));
      return { dir, app: join(dir, 'extra/app') };
    };

    const quiet = () => vi.spyOn(console, 'warn').mockImplementation(() => {});

    it('is refused when the root lacks a name in dependencies, naming both ways out', () => {
      const { app } = unlisted({ typescript: '^5.0.0' });
      expect(() => collectSourceSnapshot(app)).toThrow(/not a member of it[\s\S]*does not declare: vite\.[\s\S]*packages[\s\S]*pnpm-workspace\.yaml[\s\S]*its own/);
    });

    it('packs with a note naming them when only devDependencies are missing at the root', () => {
      const { app } = unlisted({ vite: '^5.0.0' });
      const warn = quiet();
      expect(collectSourceSnapshot(app).directory).toBe('extra/app');
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/not a member[\s\S]*declare typescript/));
    });

    it('packs with a note when a hoisting setting may bring the missing name from the root', () => {
      const { dir, app } = unlisted({ typescript: '^5.0.0' });
      writeFileSync(join(dir, '.npmrc'), 'node-linker=hoisted\n');
      const warn = quiet();
      expect(collectSourceSnapshot(app).directory).toBe('extra/app');
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/declare vite[\s\S]*hoisting/));
    });

    it('packs with a note when the root declares every dependency of the app', () => {
      const { app } = unlisted({ vite: '^5.0.0', typescript: '^5.0.0' });
      const warn = quiet();
      expect(collectSourceSnapshot(app).directory).toBe('extra/app');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('not a member'));
    });

    it('says what it needed when pnpm is not there', () => {
      const { app } = unlisted({});
      const path = process.env.PATH;
      process.env.PATH = '';
      try { expect(() => collectSourceSnapshot(app)).toThrow(/needs pnpm/); } finally { process.env.PATH = path; }
    });

    it('packs only itself when it has a pnpm-workspace.yaml of its own', () => {
      const { app } = unlisted({});
      writeFileSync(join(app, 'pnpm-workspace.yaml'), 'packages: []\n');
      const snapshot = collectSourceSnapshot(app);
      expect(snapshot.directory).toBe('.');
      expect(snapshot.files.map((f) => f.path).sort()).toEqual(['package.json', 'pnpm-workspace.yaml']);
    });
  });

  it('uploads a workspace member whose pnpm lockfile sits at the workspace root', async () => {
    const dir = workspace();
    writeFileSync(join(dir, 'pnpm-lock.yaml'), '');
    vi.stubGlobal('fetch', async () => Response.json({ id: 'v1', admission: 'admitted', deploymentRef: 'r', verticalSlug: 'demo' }));
    await expect(push({ dir: join(dir, 'apps/demo'), slug: 'demo', version: '1.0.0', controlPlaneUrl: 'https://cp.test', authHeader: {} })).resolves.toMatchObject({ id: 'v1' });
  });

  describe('a tree over the upload limit (#4196)', () => {
    // Two sparse 20 MB files: 53 MB of base64 together, over the 48 MiB limit, and neither alone.
    const PLATFORM_BYTES = 20_000_000;
    const platformHash = createHash('sha256').update(new Uint8Array(PLATFORM_BYTES)).digest('hex');
    const large = () => {
      const dir = workspace();
      writeFileSync(join(dir, 'pnpm-lock.yaml'), '');
      for (const name of ['a.ts', 'b.ts']) {
        writeFileSync(join(dir, 'packages/domain/src', name), '');
        truncateSync(join(dir, 'packages/domain/src', name), PLATFORM_BYTES);
      }
      return { dir: join(dir, 'apps/demo'), slug: 'demo', version: '1.0.0', controlPlaneUrl: 'https://cp.test', authHeader: {} };
    };
    /** A plane whose builder holds `held`, and the source requests it was sent. */
    const plane = (held: string[] | null, deploy = () => Response.json({ id: 'v1', admission: 'admitted', deploymentRef: 'r', verticalSlug: 'demo' })) => {
      const sent: string[] = [];
      vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
        if (String(url).endsWith('/source-builds/held-files')) return held ? Response.json({ id: 'i1', files: held }) : new Response(null, { status: 404 });
        sent.push(String(init!.body));
        return deploy();
      });
      return sent;
    };

    it('is pushed when what the builder does not hold is under it', async () => {
      const sent = plane([platformHash]);
      await expect(push(large())).resolves.toMatchObject({ id: 'v1' });
      expect(sent).toHaveLength(1);
      const files = new Map((JSON.parse(sent[0]!).snapshot.files as { path: string }[]).map((f) => [f.path, f]));
      expect(files.get('packages/domain/src/a.ts')).toEqual({ path: 'packages/domain/src/a.ts', sha256: platformHash, executable: false });
      expect(files.get('apps/demo/package.json')).toHaveProperty('base64');
    });

    it('is refused before any upload when the builder holds too little of it, or lists nothing', async () => {
      for (const held of [['0'.repeat(64)], null]) {
        const sent = plane(held);
        await expect(push(large())).rejects.toThrow(/exceeds the upload limit/);
        expect(sent).toHaveLength(0);
      }
    });

    it('says to push again when the builder no longer holds a file it named, since the tree has no inline form', async () => {
      const sent = plane([platformHash], () => Response.json({ title: 'x', detail: `${HELD_SOURCE_UNRESOLVED} 1 of the 2 files` }, { status: 422 }));
      await expect(push(large())).rejects.toThrow(/push again/);
      expect(sent).toHaveLength(1);
    });
  });

  it.skipIf(process.platform === 'win32')('refuses a symlink instead of reading files outside the source tree', () => {
    const dir = project();
    symlinkSync('/etc/passwd', join(dir, 'outside'));
    expect(() => collectSourceSnapshot(dir)).toThrow(/symlink/);
  });
});

/** One listing for the upload and for the nested-lockfile check (#4656): they cannot part. */
describe('uploadedPaths', () => {
  function tree() {
    const dir = project();
    writeFileSync(join(dir, '.gitignore'), 'preview/\n');
    for (const d of ['.tools', 'dist', 'preview', 'app']) {
      mkdirSync(join(dir, d), { recursive: true });
      writeFileSync(join(dir, d, 'package.json'), '{}');
      writeFileSync(join(dir, d, 'package-lock.json'), '{}');
    }
    writeFileSync(join(dir, 'a.txt'), 'a');
    execFileSync('git', ['-C', dir, 'add', '-f', 'dist']);
    return dir;
  }

  it('lists a dot directory, leaves out an excluded one (even tracked) and an ignored one', () => {
    const dir = tree();
    expect(uploadedPaths(dir)).toEqual([
      '.gitignore', '.tools/package-lock.json', '.tools/package.json', 'a.txt',
      'app/package-lock.json', 'app/package.json', 'package.json',
    ]);
  });

  it('is exactly what the snapshot carries, and the snapshot is unchanged', () => {
    const dir = tree();
    const snapshot = collectSourceSnapshot(dir);
    expect(snapshot.files.map((f) => f.path)).toEqual(uploadedPaths(dir));
    expect(snapshot.files.find((f) => f.path === 'a.txt')).toEqual({ path: 'a.txt', base64: 'YQ==', executable: false });
    // Pinned before the listing was shared: the whole snapshot, byte for byte.
    expect(createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')).toBe('7db9672c44ba9d0a5f1b41e9e1f5de614eae5b8b01bbbe73120a390c4b5e6b69');
  });
});
