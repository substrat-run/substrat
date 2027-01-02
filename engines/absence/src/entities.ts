import { defineEntities } from '@substrat-run/contracts';
import { z } from 'zod';
import { entryKind, isoDate, posDecimal, requestStatus, signedDecimal } from './schemas.js';

/**
 * engine-absence' entities (#697/#707).
 *
 * The leave TYPE is what the platform points at — `absence-leave-type` is the
 * only entity type this engine names in an `EntityRef`. The ledger and the
 * requests are rows it owns: an accrual is not something a grant narrows to.
 * They are declared because they are about a person, and an erasure reaches only
 * a table the model names (K-46).
 *
 * Erasure blanks `note`, the one free text, on the rows of the person the absence
 * is FOR (`data_subject_id`), whoever wrote it. The rows stay: the ledger is
 * append-only and a balance is its sum. `created_by` and `decided_by` are not
 * subject columns, so erasing a manager leaves their staff's notes alone.
 *
 * Row versus published, a third time (workorder: two columns → one `EntityRef`;
 * invites: a hash that must not be published; here: SQLite has no boolean, so
 * the row stores `active` as 0/1 and `LeaveType` publishes it as a boolean, in
 * camelCase). The registry describes what is STORED — that is what the journal
 * comparison checks against.
 */
export const absenceEntities = defineEntities({
  'leave-type': {
    table: 'absence_leave_types',
    fields: z.object({
      key: z.string(),
      floor: z.string(),
      /** 0/1 — SQLite has no boolean. `LeaveType.active` publishes it as one. */
      active: z.number(),
      created_at: z.string(),
    }),
    // The shipped DDL is `key TEXT PRIMARY KEY` — this row has no `id`, so the
    // fact has to be declared or `emitModel` cannot state it (#976).
    primaryKey: ['key'],
    key: ['key'],
  },
  'absence-entry': {
    table: 'absence_ledger',
    fields: z.object({
      id: z.string(),
      subject_type: z.string(),
      subject_id: z.string(),
      data_subject_id: z.string(),
      leave_type_key: z.string(),
      entry_kind: entryKind,
      delta: signedDecimal,
      effective_date: isoDate,
      request_id: z.string().nullable(),
      note: z.string().nullable(),
      created_by: z.string(),
      created_at: z.string(),
    }),
    erasable: ['note'],
    erasure: { subjects: ['data_subject_id'] },
  },
  'absence-request': {
    table: 'absence_requests',
    fields: z.object({
      id: z.string(),
      subject_type: z.string(),
      subject_id: z.string(),
      data_subject_id: z.string(),
      leave_type_key: z.string(),
      start_date: isoDate,
      end_date: isoDate,
      days: posDecimal,
      status: requestStatus,
      note: z.string().nullable(),
      decided_by: z.string().nullable(),
      decided_at: z.string().nullable(),
      created_by: z.string(),
      created_at: z.string(),
    }),
    erasable: ['note'],
    erasure: { subjects: ['data_subject_id'] },
  },
});

/** The stored row. `LeaveType` is the published projection of it. */
export const leaveTypeRow = absenceEntities['leave-type'].fields;
