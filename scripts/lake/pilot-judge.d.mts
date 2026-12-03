/**
 * Types for `pilot-judge.mjs`, for a TypeScript suite that holds a lake row to the pilot's rules
 * (demos/todo/test/lake-seal.test.ts). Only what such a suite calls; the module is the source.
 */

export type Verdict = 'pass' | 'fail' | 'pending' | 'unproven';

export interface PilotCheck {
  id: string;
  verdict: Verdict;
  says: string;
  required?: boolean;
}

export interface PilotInputs {
  scopeId: string;
  eventId?: string;
  since: string;
  now: number;
  committedAt?: string | number;
  readiness?: unknown;
  comparison?: unknown;
  eventRows?: readonly Record<string, unknown>[];
  messageDeliveryEvents?: readonly Record<string, unknown>[];
  appDeliveryEvents?: readonly Record<string, unknown>[];
}

export function judgePilot(inputs: PilotInputs): { outcome: 'pass' | 'fail' | 'pending' | 'inconclusive'; since: string; checks: PilotCheck[] };
export function payloadShape(raw: unknown): 'sealed' | 'null' | 'clear';
export function exitCodeOf(outcome: string): 0 | 1 | 2;
