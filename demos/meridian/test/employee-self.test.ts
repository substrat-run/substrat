import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { linkedEmployee } from '../src/employee-self.js';

describe('linkedEmployee', () => {
  it('names the record and the login a create-employee result links', () => {
    const principal = ulid();
    expect(linkedEmployee({ id: 'emp-1', principal_ref: principal })).toEqual({
      entity: { entityType: 'employee', entityId: 'emp-1' },
      principal,
    });
  });

  it.each([
    ['no login', { id: 'emp-1', principal_ref: null }],
    ['a login that is not a principal id', { id: 'emp-1', principal_ref: 'not a principal' }],
    ['no record id', { principal_ref: ulid() }],
    ['no result', null],
  ])('names nothing for %s', (_, result) => {
    expect(linkedEmployee(result)).toBeNull();
  });
});
