import { z } from '@substrat-run/contracts';
import {
  createEmployeeInput,
  logTimeInput,
  payrollExportInput,
  setTermsInput,
  submitExpenseInput,
} from './inputs.js';
import { employeeRow, employmentTermsRow, expenseRow, timeEntryRow } from './schemas.js';

/**
 * The payloads of the six `hr.*` events Meridian emits from code (#3367).
 *
 * No operation's `emits` declares them: each is a `ctx.emit` inside a handler,
 * with a payload that is not a pick of the operation's output. So the module
 * states them in `emittedPayloads`, and the generated AsyncAPI contract
 * (`asyncapi.json`, `pnpm lint:asyncapi --check`) carries each as JSON Schema
 * instead of saying the message is undeclared.
 *
 * Every field is the parser that already holds the value it carries: an input
 * field is the operation input's own schema, an id or a stored value is the row
 * schema's. The payloads themselves are the ones these events always had; each
 * emit site in `module.ts` is held to its schema here by `satisfies`, and
 * `test/emitted-payloads.test.ts` parses what the outbox actually holds.
 *
 * Declarative only. The host never reads `emittedPayloads`, so nothing about
 * how these events are emitted or delivered changes.
 */

const count = z.number().int().nonnegative();

export const employeeCreatedPayload = z.object({
  employeeId: employeeRow.shape.id,
  number: createEmployeeInput.shape.number,
});

export const employmentTermsSetPayload = z.object({
  employeeId: setTermsInput.shape.employeeId,
  termsId: employmentTermsRow.shape.id,
  roleTitle: setTermsInput.shape.roleTitle,
});

export const timeLoggedPayload = z.object({
  entryId: timeEntryRow.shape.id,
  employeeId: logTimeInput.shape.employeeId,
  // Optional on the way in, stored and emitted as null.
  projectId: timeEntryRow.shape.project_id,
  workDate: logTimeInput.shape.workDate,
  hours: logTimeInput.shape.hours,
});

export const expenseSubmittedPayload = z.object({
  expenseId: expenseRow.shape.id,
  employeeId: submitExpenseInput.shape.employeeId,
  amount: submitExpenseInput.shape.amount,
  // The input defaults it to SEK; the event carries the parsed value, always present.
  currency: submitExpenseInput.shape.currency.unwrap(),
  category: submitExpenseInput.shape.category,
});

export const expenseDecidedPayload = z.object({
  expenseId: expenseRow.shape.id,
  employeeId: expenseRow.shape.employee_id,
  // The status the decision moved the expense to.
  decision: expenseRow.shape.status.extract(['approved', 'rejected']),
});

export const payrollExportedPayload = z.object({
  fromDate: payrollExportInput.shape.fromDate,
  toDate: payrollExportInput.shape.toDate,
  expenseCount: count,
  absenceBookings: count,
});

/** `ModuleRegistration.emittedPayloads` for `meridianModule`: one entry per `hr.*` type its manifest emits. */
export const meridianEmittedPayloads = [
  { type: 'hr.employee-created', schemaVersion: 1, payload: employeeCreatedPayload },
  { type: 'hr.employment-terms-set', schemaVersion: 1, payload: employmentTermsSetPayload },
  { type: 'hr.time-logged', schemaVersion: 1, payload: timeLoggedPayload },
  { type: 'hr.expense-submitted', schemaVersion: 1, payload: expenseSubmittedPayload },
  { type: 'hr.expense-decided', schemaVersion: 1, payload: expenseDecidedPayload },
  { type: 'hr.payroll-exported', schemaVersion: 1, payload: payrollExportedPayload },
] as const;
