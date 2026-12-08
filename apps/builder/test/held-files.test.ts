import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { HELD_SOURCE_UNRESOLVED, sourceSnapshot, type SourceSnapshot } from '@substrat-run/contracts';
// @ts-expect-error plain node with no types: the image runs it before install.
import { dockerIgnored, index, sha256, store } from '../src/held-store.mjs';
import { heldFilesAnswer, HELD_INDEX_ASSET } from '../src/held-files.js';
import { stageTree } from '../src/stage-tree.js';

const scratch = mkdtempSync(join(tmpdir(), 'held-files-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const dir = (name: string) => { const path = join(scratch, name); mkdirSync(path, { recursive: true }); return path; };

/** A platform checkout: two packages, a doc .dockerignore keeps out, and a file nothing tracks. */
function checkout(): string {
  const root = dir('checkout');
  const files: Record<string, string> = {
    '.dockerignore': '# out of the image\ndocs\n**/*.log\n',
    'pnpm-lock.yaml': 'lockfileVersion: 9\n',
    'packages/kernel/src/index.ts': 'export const kernel = 1;\n',
    'packages/kernel/package.json': '{"name":"@substrat-run/kernel"}\n',
    'demos/app/package.json': '{"name":"app"}\n',
    'docs/guide.md': 'not in the image\n',
    'packages/kernel/build.log': 'not in the image either\n',
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });
  writeFileSync(join(root, 'untracked.txt'), 'never indexed\n');
  return root;
}

/** Every file under `root` but `.git`, with its content and mode, for comparing two staged trees. */
function tree(root: string, prefix = ''): Record<string, string> {
  return Object.fromEntries(readdirSync(join(root, prefix)).filter((n) => n !== '.git').flatMap((name) => {
    const path = prefix ? `${prefix}/${name}` : name;
    const stat = statSync(join(root, path));
    return stat.isDirectory() ? Object.entries(tree(root, path)) : [[path, `${(stat.mode & 0o777).toString(8)} ${readFileSync(join(root, path), 'base64')}`]];
  }));
}

describe('held files (#4196)', () => {
  const root = checkout();
  const held = dir('held');
  store(root, held);
  const listed = index(root) as { id: string; files: string[] };
  const inline = (path: string, executable = false) => ({ path, base64: readFileSync(join(root, path)).toString('base64'), executable });
  const byContent = (path: string, executable = false) => ({ path, sha256: sha256(readFileSync(join(root, path))), executable });

  it('indexes the tracked files the image holds, leaving out what .dockerignore keeps from it', () => {
    const hashOf = (path: string) => sha256(readFileSync(join(root, path)));
    for (const path of ['packages/kernel/src/index.ts', 'pnpm-lock.yaml', 'demos/app/package.json']) {
      expect(listed.files).toContain(hashOf(path));
      expect(readdirSync(held)).toContain(hashOf(path));
    }
    for (const path of ['docs/guide.md', 'packages/kernel/build.log', 'untracked.txt']) expect(listed.files).not.toContain(hashOf(path));
    expect(listed.id).toBe(sha256([...listed.files].sort().join('\n')));
  });

  it('reads .dockerignore as Docker does, and refuses an exception rather than misread it', () => {
    const ignored = dockerIgnored('node_modules\n**/dist\n*.zip\nsecrets/*.env\n');
    expect(['node_modules/x', 'a/b/dist/c.js', 'dist', 'x.zip', 'secrets/a.env'].map(ignored)).toEqual([true, true, true, true, true]);
    expect(['a/node_modules/x', 'a/x.zip', 'secrets/a/b.env', 'distant/a.ts'].map(ignored)).toEqual([false, false, false, false]);
    expect(() => dockerIgnored('docs\n!docs/keep.md\n')).toThrow(/not supported/);
  });

  it('stages a tree named by content byte for byte as the same tree sent inline, which a CLI from before #4196 still sends', () => {
    const files = [inline('pnpm-lock.yaml'), inline('demos/app/package.json'), inline('packages/kernel/package.json', true), inline('packages/kernel/src/index.ts')];
    const sent = sourceSnapshot.parse({ files, directory: 'demos/app' });
    const named = sourceSnapshot.parse({ files: [files[0], files[1], byContent('packages/kernel/package.json', true), byContent('packages/kernel/src/index.ts')], directory: 'demos/app' });
    const a = dir('stage-inline');
    const b = dir('stage-held');
    writeFileSync(join(b, 'stale.ts'), 'a deletion the push makes');
    stageTree(a, sent, held);
    stageTree(b, named, held);
    expect(tree(b)).toEqual(tree(a));
  });

  it('refuses a file it does not hold, or holds with other content, before touching the tree', () => {
    const target = dir('stage-refused');
    writeFileSync(join(target, 'kept.ts'), 'still here');
    const forged = mkdtempSync(join(scratch, 'forged-'));
    writeFileSync(join(forged, 'a'.repeat(64)), 'content that does not hash to its name');
    for (const [snapshot, store] of [
      [{ files: [inline('demos/app/package.json'), { path: 'packages/kernel/src/new.ts', sha256: 'b'.repeat(64) }], directory: 'demos/app' }, held],
      [{ files: [inline('demos/app/package.json'), { path: 'packages/kernel/src/index.ts', sha256: 'a'.repeat(64) }], directory: 'demos/app' }, forged],
    ] as const) {
      expect(() => stageTree(target, sourceSnapshot.parse(snapshot) as SourceSnapshot, store)).toThrow(HELD_SOURCE_UNRESOLVED);
    }
    expect(readdirSync(target)).toEqual(['kept.ts']);
  });

  it('lists the index only behind its switch, and only an index it can read', async () => {
    const assets = (body: unknown, ok = true) => ({
      fetch: async (request: Request) => {
        expect(new URL(request.url).pathname).toBe(HELD_INDEX_ASSET);
        return ok ? Response.json(body) : new Response('not found', { status: 404 });
      },
    });
    expect((await heldFilesAnswer({ ASSETS: assets(listed) })).status).toBe(404);
    expect((await heldFilesAnswer({ SOURCE_HELD_FILES: 'on', ASSETS: assets(listed, false) })).status).toBe(404);
    expect((await heldFilesAnswer({ SOURCE_HELD_FILES: 'on', ASSETS: assets({ files: ['not a hash'] }) })).status).toBe(404);
    const served = await heldFilesAnswer({ SOURCE_HELD_FILES: 'on', ASSETS: assets(listed) });
    expect(await served.json()).toEqual(listed);
  });
});
