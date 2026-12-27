import { expect } from 'vitest';
import type { SubjectShredOwed } from '@substrat-run/contracts';

/**
 * #37: an erasure refused for a reason that passes is owed: answered `202` with its row, the refusal's
 * status opening the row's reason. Answers the body.
 */
export async function expectOwed(res: Response, refusal: number): Promise<SubjectShredOwed> {
  const text = await res.clone().text();
  expect(res.status, text).toBe(202);
  const body = JSON.parse(text) as SubjectShredOwed;
  expect(body.owed.reason.startsWith(`${refusal}: `), text).toBe(true);
  return body;
}
