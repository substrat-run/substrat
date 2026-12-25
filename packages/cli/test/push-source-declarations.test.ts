import { describe, expect, it } from 'vitest';
import { built, pushRun, vertical } from './push-harness.js';

/**
 * #4315: which key reads a connector's items (`sourceReads`) and which uploads to its storage
 * (`sourceWrites`). Driven through the real push (./push-harness.ts), refused before anything uploads.
 */
describe.runIf(built)('push holds the source read and write declarations together (#4315)', () => {
  const read = { provider: 'acme.files', permission: 'helpdesk:read', entityType: 'folder' };
  const write = { provider: 'acme.files', permission: 'helpdesk:read', entityType: 'folder', maxBytes: 1024 };

  it.each<[string, Record<string, unknown>, RegExp]>([
    ['a read under a key no module declares', { sourceReads: [{ ...read, permission: 'helpdesk:other' }] }, /source reads: 'acme.files' is read with 'helpdesk:other', which no registered module declares/],
    ['a read declared twice', { sourceReads: [read, read] }, /source reads: 'acme.files' is declared more than once/],
    ['a write under a key no module declares', { sourceWrites: [{ ...write, permission: 'helpdesk:other' }] }, /source writes: 'acme.files' is uploaded to with 'helpdesk:other', which no registered module declares/],
    ['a write declared twice', { sourceWrites: [write, write] }, /source writes: 'acme.files' is declared more than once/],
  ])('refuses %s', (_name, declares, said) => {
    const r = pushRun(vertical([{ id: 'helpdesk', ...declares }]));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(said);
    expect(r.stdout).not.toMatch(/^MANIFEST /m);
  });

  it('passes a read and a write that hold together', () => {
    const r = pushRun(vertical([{ id: 'helpdesk', sourceReads: [read], sourceWrites: [write] }]));
    expect(r.stderr).not.toMatch(/source (reads|writes):/);
  });
});
