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

// A route back held after the facet's seal is read the same way: what staff are shown never fails the read.
describe('facetMoveState reads a rollback by wakes', () => {
  const base = { class: 'supervised', registration: null };
  const registration = { scopeId: 's', requestedAt: '2026-12-16T00:00:00.000Z', attempts: 0 };
  it.each([
    ['an older version that says nothing of one', undefined, undefined],
    ['none registered', null, null],
    ['one with a phase this reader does not know', { registration, progress: { phase: 'later', try: 1 } }, { registration, progress: { phase: 'unknown', try: 1 } }],
    ['another shape, as not said', { registration: 'x' }, undefined],
  ])('%s', (_name, rollback, read) => {
    expect(facetMoveState.parse({ ...base, ...(rollback === undefined ? {} : { rollback }) }).rollback).toEqual(read);
  });
});

describe("facetMoveState reads a held route back leniently", () => {
  it.each([
    ['a refusal a later adapter names is kept, with its words', { refused: 'other-shape', state: 'in words' }, { refused: 'other-shape', state: 'in words' }],
    ['a route back of another shape is left out', { refused: 3 }, undefined],
  ])('%s', (_name, routeBack, read) => {
    const parsed = facetMoveState.parse({ class: 'supervised', registration: null, routeBack });
    expect(parsed).toEqual({ class: 'supervised', registration: null, ...(read ? { routeBack: read } : {}) });
  });
});

// The route's last move by a wake: one of another shape reads as not known, never as a move that did not happen.
describe('facetMoveState reads a route moved by a wake leniently', () => {
  it.each([
    ['a move by a wake is kept', { to: 'object', at: '2026-12-26T00:00:00.000Z', by: 'wake' }, { to: 'object', at: '2026-12-26T00:00:00.000Z', by: 'wake' }],
    ['one of another shape is left out', { to: 'object', by: 'platform' }, undefined],
  ])('%s', (_name, lastWakeRoute, read) => {
    const parsed = facetMoveState.parse({ class: 'object', registration: null, lastWakeRoute });
    expect(parsed).toEqual({ class: 'object', registration: null, ...(read ? { lastWakeRoute: read } : {}) });
  });
});
