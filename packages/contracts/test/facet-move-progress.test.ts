import { describe, expect, it } from 'vitest';
import { facetMoveState } from '../src/index.js';

// The state read stands in front of every rollback a control plane runs: a progress this reader does not
// know must never fail it, or one adapter adding a phase blocks rollbacks from every older control plane.
describe('facetMoveState reads a move\'s progress leniently', () => {
  const registration = { scopeId: '01KSCOPE00000000000000000A', requestedAt: '2026-12-16T00:00:00.000Z', attempts: 1 };
  it.each([
    ['a phase a later adapter names reads as unknown, the rest kept', { phase: 'verifying', run: 'parked', try: 2, pages: 4 }, { phase: 'unknown', try: 2, pages: 4 }],
    ['a progress of another shape is left out', { phase: 'copying', try: 'two' }, undefined],
    ['a progress that is no object is left out', 'copying', undefined],
  ])('%s', (_name, progress, read) => {
    const parsed = facetMoveState.parse({ class: 'object', registration, progress });
    expect(parsed).toEqual({ class: 'object', registration, ...(read ? { progress: read } : {}) });
  });
});
