import { describe, expect, it } from 'vitest';
import { AUTO_ADMISSION_NOTE } from '../src/registry.js';

describe('AUTO_ADMISSION_NOTE', () => {
  // The note is stored in `vertical_versions.admission_note` and compared by equality at the staff
  // seam (listing, a staff admit's vouch, promote and rollback refusals, the console's fleet view).
  // A new spelling would make every version stored under the old one read as staff-admitted, so it
  // keeps the words it shipped with, whatever the outward words become (D-75).
  it('stays the value already stored', () => {
    expect(AUTO_ADMISSION_NOTE).toBe('auto-admitted: private vertical');
  });
});
