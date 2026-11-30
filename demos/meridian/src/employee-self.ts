/**
 * Which login an employee record was just linked to, read off `hr/create-employee`'s result.
 *
 * An employee's authority is not a role: it is the `employee` shape (EMPLOYEE_SELF in
 * `provision.ts`), held on their own record. The platform's reconcile tops a holder up, but it
 * gives the shape to nobody who does not hold it yet, so a record created with a login attached
 * (`principalRef`) is given the shape at once by the route that created it (`routes.ts`).
 * Without that, a linked employee lands on "My work" and every log-time is denied.
 *
 * Plain, so a node test drives it: the routes module compiles with the worker entry.
 */
import { principalId, type EntityRef, type PrincipalId } from '@substrat-run/contracts';

/** The operation whose result can link a record to a login. */
export const CREATE_EMPLOYEE = 'hr/create-employee';

/**
 * The record and the login it names, or null when the result names no login. A value that is not
 * a principal id is not a grantable subject: the record is already written by an operation that
 * succeeded, so it is skipped rather than thrown on.
 */
export function linkedEmployee(result: unknown): { entity: EntityRef; principal: PrincipalId } | null {
  const row = result as { id?: unknown; principal_ref?: unknown } | null;
  if (!row || typeof row.id !== 'string' || !row.id || typeof row.principal_ref !== 'string') return null;
  const principal = principalId.safeParse(row.principal_ref);
  if (!principal.success) return null;
  return { entity: { entityType: 'employee', entityId: row.id }, principal: principal.data };
}
