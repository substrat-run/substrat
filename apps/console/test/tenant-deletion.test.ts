import { describe, expect, it } from 'vitest';
import { deletionNote } from '../src/lib/tenant-deletion';

const NOW = Date.parse('2027-01-10T12:00:00Z');
const deleting = { status: 'deleting', deletingAt: '2026-12-21T12:00:00Z' } as const;

describe('what a team marked for deletion waits for', () => {
  it('says the team waits for a person when no window is set, and for the date when one is', () => {
    expect(deletionNote(deleting, { archivedScopeDays: null, scopeBackupDays: null, deletedTenantDays: null }, NOW)).toBe(
      'marked for deletion 20 days ago; deleted only when a person presses Reap now, no window set',
    );
    expect(deletionNote(deleting, { archivedScopeDays: null, scopeBackupDays: null, deletedTenantDays: 30 }, NOW)).toMatch(/^marked for deletion 20 days ago; deleted from .*2027.*, or when a person presses Reap now$/);
  });

  it('does not claim a window it was not told, and a team never dated is not given a due date', () => {
    expect(deletionNote(deleting, null, NOW)).toBe('marked for deletion 20 days ago; the window for deleting it is unknown');
    expect(deletionNote({ status: 'deleting', deletingAt: null }, { archivedScopeDays: null, scopeBackupDays: null, deletedTenantDays: 30 }, NOW)).toBe(
      'marked for deletion, date not recorded; the window never reaps it, only a person pressing Reap now',
    );
    expect(deletionNote({ status: 'active', deletingAt: null }, null, NOW)).toBeNull();
  });
});
