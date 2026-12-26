import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boundaryLintOlderNote, bundledBoundaryLintVersion, installedBoundaryLintVersion } from '../src/lint-version.js';

describe('the boundary-lint freshness note (#4590)', () => {
  it.each([
    ['0.10.5', '0.11.0', true],
    ['0.11.0', '0.11.0', false],
    ['0.11.1', '0.11.0', false],
    ['0.9.9', '1.0.0', true],
    [null, '0.11.0', false],
    ['0.10.5', null, false],
    ['garbled', '0.11.0', false],
  ])('local %s against bundled %s warns: %s', (local, bundled, warns) => {
    const note = boundaryLintOlderNote(local, bundled);
    if (warns) expect(note).toContain(`${local}, older than the ${bundled}`);
    else expect(note).toBeNull();
  });

  it('reads the bundled version and a project\'s installed one, from a parent directory too', () => {
    expect(bundledBoundaryLintVersion()).toMatch(/^\d+\.\d+\.\d+/);
    const root = mkdtempSync(join(tmpdir(), 'substrat-lintver-'));
    expect(installedBoundaryLintVersion(join(root, 'app'))).toBeNull();
    const dir = join(root, 'node_modules', '@substrat-run', 'boundary-lint');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.10.5' }));
    mkdirSync(join(root, 'app'));
    expect(installedBoundaryLintVersion(join(root, 'app'))).toBe('0.10.5');
  });
});
