import { describe, expect, it } from 'vitest';
import { KERNEL_SCOPE_MARK, kernelScopeOf, storedDeployManifest } from '../src/index.js';

const js = (name: string, text: string, contentType = 'application/javascript+module') => ({ name, contentType, content: new TextEncoder().encode(text) });

describe('kernelScopeOf: whether an upload carries a kernel scope', () => {
  it('finds the mark in any module, not only the entry, and in an escaped or joined spelling', () => {
    expect(kernelScopeOf([js('worker.js', 'export default {}')])).toEqual({ kernelScope: false });
    expect(kernelScopeOf([js('worker.js', 'export default {}'), js('chunk-1.js', `db.exec("${KERNEL_SCOPE_MARK} (id TEXT)")`)])).toEqual({ kernelScope: true });
    // A supervised scope's facet is text too.
    expect(kernelScopeOf([js('worker.js', 'x'), js('scope.facet', `\`${KERNEL_SCOPE_MARK} (\``, 'text/plain')])).toEqual({ kernelScope: true });
    const escaped = KERNEL_SCOPE_MARK.replace('_substrat', '\\x5fsubstrat').replace('TABLE', '\\u0054ABLE');
    expect(kernelScopeOf([js('worker.js', `"${escaped} ("`)])).toEqual({ kernelScope: true });
    expect(kernelScopeOf([js('worker.js', `"CREATE TABLE IF NOT EXISTS "+"_substrat_outbox ("`)])).toEqual({ kernelScope: true });
    // A query that only reads the table is not a scope: the host libraries an app without one links read it.
    expect(kernelScopeOf([js('worker.js', 'SELECT id FROM _substrat_outbox WHERE 1')])).toEqual({ kernelScope: false });
  });

  it('finds the mark through formatting: a newline, a tab, a run of spaces, lower case, an escaped newline in a literal', () => {
    for (const text of [
      'db.exec(`create table if not exists\n  _substrat_outbox (id TEXT)`)',
      'db.exec("CREATE TABLE IF NOT EXISTS\\n\\t_substrat_outbox (id TEXT)")',
      'db.exec("CREATE   TABLE IF  NOT EXISTS _substrat_outbox(id TEXT)")',
      'db.exec("create table if not exists _substrat_outbox_pruned (id TEXT)")',
    ]) {
      expect(kernelScopeOf([js('worker.js', text)])).toEqual({ kernelScope: true });
    }
  });

  it('is in doubt, not exempt, when a module is not text it can read or nothing was readable; the platform\'s own modules are skipped', () => {
    expect(kernelScopeOf([js('worker.js', 'x'), { name: 'm.wasm', contentType: 'application/wasm', content: new Uint8Array([0, 97, 115, 109]) }])).toMatchObject({ kernelScope: 'unknown' });
    expect(kernelScopeOf([])).toMatchObject({ kernelScope: 'unknown' });
    // The mark in a module the app does not own says nothing of the app.
    expect(kernelScopeOf([js('worker.js', 'x'), js('platform-entry.js', KERNEL_SCOPE_MARK)], new Set(['platform-entry.js']))).toEqual({ kernelScope: false });
  });

  it('records the exemption only as false', () => {
    expect(storedDeployManifest.shape.platformKernelScope.safeParse(false).success).toBe(true);
    expect(storedDeployManifest.shape.platformKernelScope.safeParse(true).success).toBe(false);
    expect(storedDeployManifest.shape.platformKernelScope.safeParse(undefined).success).toBe(true);
  });
});
