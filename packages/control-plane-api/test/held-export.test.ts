import { describe, expect, it } from 'vitest';
import { CAPTURE_REFUSALS, scopeId, type ScopeDumpChange, type ScopeDumpPageTable } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { ulid } from '@substrat-run/kernel';
import type { TransferEnds } from '../src/vertical-client.js';
import { EXPORT_MAX_BYTES, exportBudget, readScopeForExport } from '../src/held-export.js';

/**
 * An export's read of a scope: a page at a time with the writes caught meanwhile applied, never the
 * whole-scope call, which resets a live app's object when the scope is larger than its memory.
 */
describe('a scope read for an export', () => {
  const S = scopeId.parse(ulid());
  const notes = (rows: [number, string][]): ScopeDumpPageTable => ({
    name: 'notes', ddl: 'CREATE TABLE notes (body TEXT)', columns: ['body'],
    rows: rows.map(([, body]) => [body]), rowids: rows.map(([rowid]) => rowid),
  });
  const gone = () => new ControlPlaneError(412, CAPTURE_REFUSALS.gone);

  /** A source of two pages (rowids 1–2, then 3) and `changes` batches, its calls recorded. */
  const source = (over: { changes?: (asked: number) => { tables: ScopeDumpChange[]; final: boolean }; revision?: () => string } = {}) => {
    const calls: string[] = [];
    let asked = 0;
    const ends = {
      exportScope: async () => {
        calls.push('whole');
        return [{ name: 'notes', ddl: 'CREATE TABLE notes (body TEXT)', columns: ['body'], rows: [['whole']] }];
      },
      exportScopePage: async (_s: string, cursor: string | null, opts: { capture?: string }) => {
        calls.push(`page ${cursor ?? 'first'}${opts.capture ? ' captured' : ''}`);
        return {
          tables: [cursor === null ? notes([[1, 'one'], [2, 'two']]) : notes([[3, 'three']])],
          next: cursor === null ? 'p2' : null,
          loadStamp: null,
          revision: over.revision?.() ?? 'r0',
          ...(opts.capture ? { captured: true as const } : {}),
        };
      },
      exportScopeChanges: async () => ({ ...(over.changes?.(asked++) ?? { tables: [], final: true }), revision: 'r1' }),
      endScopeCapture: async () => void calls.push('end capture'),
    };
    return { ends: ends as unknown as TransferEnds['source'], calls };
  };
  const bodies = (tables: { rows: unknown[][] }[]) => tables.map((t) => t.rows.map(([body]) => body));

  it('reads pages, applies the writes taken meanwhile, and never asks for the scope whole', async () => {
    const { ends, calls } = source({
      changes: () => ({ tables: [{ ...notes([[1, 'one, changed'], [9, 'late']]), deleted: [2] }], final: true }),
    });
    const tables = await readScopeForExport(ends, S, exportBudget());
    // A changed row keeps its place, and the file carries no rowids.
    expect(tables).toEqual([
      { name: 'notes', ddl: 'CREATE TABLE notes (body TEXT)', columns: ['body'], rows: [['one, changed'], ['three'], ['late']] },
    ]);
    expect(calls).toEqual(['page first captured', 'page p2 captured']);
  });

  it('a change that carries its table whole replaces it', async () => {
    const { rowids: _, ...whole } = notes([[1, 'only']]);
    const { ends } = source({ changes: () => ({ tables: [{ ...whole, deleted: [] }], final: true }) });
    expect(bodies(await readScopeForExport(ends, S, exportBudget()))).toEqual([['only']]);
  });

  it('a capture lost part-way starts again, keeping nothing of the first read', async () => {
    const { ends, calls } = source({
      changes: (asked) => {
        if (asked === 0) throw gone();
        return { tables: [], final: true };
      },
    });
    expect(bodies(await readScopeForExport(ends, S, exportBudget()))).toEqual([['one', 'two', 'three']]);
    expect(calls.filter((c) => c === 'page first captured')).toHaveLength(2);
  });

  it('past the limit it is refused with the copy ended at the source, one budget across every scope in the file', async () => {
    expect(exportBudget().max).toBe(EXPORT_MAX_BYTES);
    expect(EXPORT_MAX_BYTES).toBe(32 * 1024 * 1024);
    // 'one' + 'two' + 'three' is 11.
    const budget = exportBudget(16);
    await readScopeForExport(source().ends, S, budget);
    expect(budget.bytes).toBe(11);
    const second = source();
    const refused = await readScopeForExport(second.ends, S, budget).catch((e: unknown) => e);
    expect(refused).toMatchObject({ status: 413, message: expect.stringContaining('Take a backup of it instead') });
    expect(second.calls).toEqual(['page first captured', 'end capture']);
  });

  it('a cell weighs what it holds: a null next to nothing, bytes and a large integer as they are written', async () => {
    const budget = exportBudget();
    const row = [null, 7, 1.23456789012, new Uint8Array([1, 2]), 9007199254740993n];
    const page = { tables: [{ name: 'cells', ddl: 'CREATE TABLE cells (a, b, c, d, e)', columns: ['a', 'b', 'c', 'd', 'e'], rows: [row] }], next: null, loadStamp: null, revision: 'r0' };
    await readScopeForExport({ ...source().ends, exportScopePage: async () => page } as unknown as TransferEnds['source'], S, budget, { quiet: true });
    expect(budget.bytes).toBe(1 + 1 + 8 + btoa('12').length + JSON.stringify({ $int: '9007199254740993' }).length);
  });

  it('a kept copy is read without a capture, which would write to it, and again if it moved', async () => {
    const revisions = ['r0', 'r1', 'r1', 'r1'];
    const { ends, calls } = source({ revision: () => revisions.shift()! });
    expect(bodies(await readScopeForExport(ends, S, exportBudget(), { quiet: true }))).toEqual([['one', 'two', 'three']]);
    expect(calls).toEqual(['page first', 'page p2', 'page first', 'page p2']);
  });

  it('a deployment that predates the paged verbs is read whole', async () => {
    const { ends } = source();
    const old = { ...ends, exportScopePage: async () => 'predates' as const } as unknown as TransferEnds['source'];
    expect(bodies(await readScopeForExport(old, S, exportBudget()))).toEqual([['whole']]);
  });
});
