import { describe, expect, it } from 'vitest';
import { ControlPlaneError, copyRefusalOf } from '../src/index.js';

/** #5537: which failures of a fork's delete may offer to delete it without a copy. */
describe('copyRefusalOf', () => {
  const answered = (status: number, body?: unknown) => new ControlPlaneError(status, 'x', undefined, { body });

  it.each<[string, unknown, 'refused' | 'unanswered' | null]>([
    ['a refused copy', answered(409, { status: 409, copyRefused: true }), 'refused'],
    ['no answer at all', answered(0), 'unanswered'],
    ['a failure that is not the plane’s answer', answered(503, '<html>'), 'unanswered'],
    ['another refusal', answered(409, { status: 409, reason: 'plan_changed' }), null],
    ['a failed wipe the plane answered', answered(502, { status: 502 }), null],
    ['a refused caller', answered(403), null],
    ['something that is not the plane’s error', new Error('x'), null],
  ])('%s', (_, error, why) => {
    expect(copyRefusalOf(error)).toBe(why);
  });
});
