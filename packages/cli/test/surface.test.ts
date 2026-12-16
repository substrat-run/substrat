import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkSurface, committedRevision, surfaceRefusal, writeSurface } from '../src/surface.js';

/**
 * `substrat surface` and the check the platform build runs with it (D-76, #3623). The fixture
 * vertical carries its OWN model-emit in its node_modules, a stand-in that renders PERMISSIONS.md
 * from the roles it is handed, so a render by any other copy would show.
 */

const write = (root: string, rel: string, body: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};

const PINNED = `export function renderPermissionsMd({ pkg, permissions }) {
  return '# ' + pkg + '\\n' + permissions.roles.map((r) => '- ' + r.key).join('\\n') + '\\n';
}\n`;

const provision = (roles: string[]) =>
  `export const permissions = { modules: [], roles: ${JSON.stringify(roles.map((key) => ({ key, permissions: [] })))} };\n`;

const git = (root: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, stdio: 'ignore' });

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'substrat-surface-'));
  write(root, 'package.json', JSON.stringify({ name: 'acme-desk', type: 'module', substrat: { permissions: 'src/provision.ts' } }));
  write(root, 'src/provision.ts', provision(['admin']));
  write(root, 'spec/model.ts', `export const model = { entities: { ticket: { table: 'desk_tickets', fields: { type: 'object' } } } };\n`);
  write(root, 'node_modules/@substrat-run/model-emit/package.json',
    JSON.stringify({ name: '@substrat-run/model-emit', version: '9.9.9', type: 'module', exports: { '.': './index.js' } }));
  write(root, 'node_modules/@substrat-run/model-emit/index.js', PINNED);
  write(root, '.gitignore', 'node_modules\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the reviewed surface (D-76)', () => {
  it('refuses a revision whose committed PERMISSIONS.md is stale, naming the file, the line and the fix', async () => {
    expect(await writeSurface(root)).toMatchObject({ written: ['model.json', 'PERMISSIONS.md'], skipped: [] });
    expect(readFileSync(join(root, 'PERMISSIONS.md'), 'utf8')).toBe('# acme-desk\n- admin\n');
    git(root, 'init', '-q');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'surface');
    expect(await checkSurface(root, committedRevision(root))).toMatchObject({ refused: false });

    // The source gains a role and the snapshot is not re-emitted: what a push of this revision carries.
    write(root, 'src/provision.ts', provision(['admin', 'agent']));
    git(root, 'commit', '-qam', 'a role, no snapshot');
    // A file written beside the source after the revision (a build step's) is not what is judged.
    await writeSurface(root);
    const report = await checkSurface(root, committedRevision(root));
    expect(report.refused).toBe(true);
    expect(report.verdicts).toEqual([
      { file: 'model.json', status: 'clean' },
      { file: 'openapi.json', status: 'none' },
      { file: 'PERMISSIONS.md', status: 'differs', line: 3, committed: null, emitted: '- agent' },
    ]);
    expect(surfaceRefusal(report)).toBe(
      "the release's reviewed surface is not what its source emits (D-76). PERMISSIONS.md is not what the source emits, " +
        'first at line 3: the revision has nothing there where re-emitting gives "- agent". Fix: in the app\'s directory run ' +
        '`substrat surface`, which re-emits model.json, openapi.json and PERMISSIONS.md from the source with the ' +
        '@substrat-run/model-emit the app pins. Commit the result and push again. PERMISSIONS.md is a human ' +
        'checkpoint: read its diff before committing it.',
    );
  });

  it('refuses a pinned renderer that drops a use widened to act as the person, which the diff has to show (D-89 Q3)', async () => {
    const using = (as: string) =>
      `export const permissions = { modules: [{ manifest: { id: 'desk', uses: [{ contract: '@acme/people.person@1', as: '${as}', personalData: false }] } }], roles: [] };\n`;
    write(root, 'src/provision.ts', using('app'));
    await expect(writeSurface(root)).resolves.toMatchObject({ written: ['model.json', 'PERMISSIONS.md'] });
    write(root, 'src/provision.ts', using('person'));
    await expect(writeSurface(root)).rejects.toThrow(/model-emit 9.9.9 this app pins does not render the contracts its modules use/);
  });

  it('checks each widened use in its own section, even when a permission description mentions the heading', async () => {
    const uses = [{ contract: '@acme/people.person@1', as: 'person', personalData: true }];
    const permissions = { modules: [{ manifest: { id: 'desk', uses, permissions: [{ key: 'ticket:read', description: 'Used through a binding to read tickets' }] } }], roles: [] };
    write(root, 'src/provision.ts', `export const permissions = ${JSON.stringify(permissions)};`);
    write(root, 'node_modules/@substrat-run/model-emit/index.js',
      `export function renderPermissionsMd({ permissions }) { return '| read | ' + permissions.modules[0].manifest.permissions[0].description + ' |'; }`);
    await expect(writeSurface(root)).rejects.toThrow(/does not render/);
  });

  it.each(['desk', 'other', 'missing data', 'wrong actor'])('checks the rendered contract row for %s', async (variant) => {
    const permissions = { modules: [{ manifest: { id: 'desk', uses: [{ contract: '@acme/people.person@1', as: 'person', personalData: true }] } }], roles: [] };
    write(root, 'src/provision.ts', `export const permissions = ${JSON.stringify(permissions)};`);
    const row = '| `@acme/people.person@1` | `desk` | **the person** | **received** |';
    const text = [
      '## 4. Used through a binding — as whom this app calls, and what it receives',
      '| Contract | Declared by | Acts as | Personal data |',
      '| --- | --- | --- | --- |',
      variant === 'other' ? row.replace('desk', 'other') : variant === 'missing data' ? row.replace('**received**', 'withheld')
        : variant === 'wrong actor' ? row.replace('**the person**', 'the app') : row,
      '## 5. Other declarations', row,
    ].join('\n');
    write(root, 'node_modules/@substrat-run/model-emit/index.js', `export function renderPermissionsMd() { return ${JSON.stringify(text)}; }`);
    if (variant === 'desk') await expect(writeSurface(root)).resolves.toMatchObject({ written: ['model.json', 'PERMISSIONS.md'] });
    else await expect(writeSurface(root)).rejects.toThrow(/does not render/);
  });

  it('passes a model.json in either spelling zod has for a union of plain types, and still names a real change', async () => {
    const older = { anyOf: [{ type: 'string' }, { type: 'null' }] };
    const newer = { type: ['string', 'null'] };
    const model = (note: object, more: object = {}) => ({
      entities: { ticket: { table: 'desk_tickets', fields: { type: 'object', properties: { note, ...more } } } },
    });
    const file = (m: object) => `${JSON.stringify(m, null, 2)}\n`;
    const judged = async (committed: string, source: object) => {
      write(root, 'spec/model.ts', `export const model = ${JSON.stringify(source)};\n`);
      await writeSurface(root);
      write(root, 'model.json', committed);
      return (await checkSurface(root)).verdicts[0];
    };
    expect(await judged(file(model(older)), model(newer))).toEqual({ file: 'model.json', status: 'clean' });
    expect(await judged(file(model(newer)), model(older))).toEqual({ file: 'model.json', status: 'clean' });

    // A field the file lacks is refused at its own line, not at the spelling above it.
    const lacking = file(model(older, { size: { type: 'string' } }));
    const refused = await judged(lacking, model(newer, { size: { type: 'number' } }));
    expect(refused).toMatchObject({ status: 'differs', emitted: expect.stringContaining('"type": "number"') });
    expect(lacking.split('\n')[refused!.line! - 1]).toBe(refused!.committed);
    // Not a file the emitter wrote.
    expect(await judged(JSON.stringify(model(older)), model(newer))).toMatchObject({ status: 'differs' });
  });

  it('refuses a file the source declares and the revision lacks, a file nothing emits, and a vertical pinning no renderer', async () => {
    rmSync(join(root, 'node_modules/@substrat-run/model-emit'), { recursive: true });
    write(root, 'PERMISSIONS.md', 'anything\n');
    // A Windows checkout's CRLF is git's conversion of the same file, not a difference.
    write(root, 'model.json', `${JSON.stringify({ entities: { ticket: { table: 'desk_tickets', fields: { type: 'object' } } } }, null, 2)}\n`.replace(/\n/g, '\r\n'));
    write(root, 'openapi.json', '{}\n');
    const report = await checkSurface(root);
    expect(report.verdicts).toEqual([
      { file: 'model.json', status: 'clean' },
      expect.objectContaining({ file: 'openapi.json', status: 'stray', note: expect.stringContaining('there is no src/api.ts') }),
      expect.objectContaining({ file: 'PERMISSIONS.md', status: 'unjudged', note: expect.stringContaining('pins no @substrat-run/model-emit') }),
    ]);
    expect(report.refused).toBe(true);

    // The two files D-76 counts as differences that #3632 only reported: what a fresh scaffold, and
    // a studio project before it pinned a renderer, would push.
    rmSync(join(root, 'openapi.json'));
    rmSync(join(root, 'model.json'));
    const missing = await checkSurface(root);
    expect(missing).toMatchObject({
      refused: true,
      verdicts: [{ file: 'model.json', status: 'absent' }, { file: 'openapi.json', status: 'none' }, { file: 'PERMISSIONS.md', status: 'unjudged' }],
    });
    expect(surfaceRefusal(missing)).toBe(
      "the release's reviewed surface is not what its source emits (D-76). model.json is not in the revision, and spec/model.ts " +
        'declares what it would describe: a missing file is a difference (D-76). PERMISSIONS.md cannot be judged: this app ' +
        'pins no @substrat-run/model-emit, so nothing renders PERMISSIONS.md at a version it chose: the file cannot be held to ' +
        "its source. Fix: in the app's " +
        'directory first pin @substrat-run/model-emit ^0.14.0 or later as a devDependency and install; then run `substrat surface`, ' +
        'which re-emits model.json, openapi.json and PERMISSIONS.md from the source with the @substrat-run/model-emit the app ' +
        'pins. Commit the result and push again. PERMISSIONS.md is a human checkpoint: read its diff before committing it.',
    );

    // Nothing declared and nothing carried is the one case with nothing to judge.
    rmSync(join(root, 'spec'), { recursive: true });
    rmSync(join(root, 'PERMISSIONS.md'));
    write(root, 'package.json', JSON.stringify({ name: 'acme-desk', type: 'module' }));
    expect(await checkSurface(root)).toMatchObject({ refused: false, verdicts: [{ status: 'none' }, { status: 'none' }, { status: 'none' }] });
  });
});
