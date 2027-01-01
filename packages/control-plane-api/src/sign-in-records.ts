import { z } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';

/**
 * What the platform and the module it puts in front of an app's entry (`platform-entry/identity-carry.ts`)
 * say to each other about one scope's sign-in records: the rows the app's sign-in store holds for it. The
 * store is one object per team and script, so a scope that is served by another script needs its rows there.
 *
 * Every answer is parsed. A script without that module hands the path to the app, and an app may answer
 * 200 with a page of its own: neither that nor a 404 says anything about what the store holds
 * ({@link SignInRecordsRefused}, `no-answer`).
 */
export const SIGN_IN_RECORDS_PATH = '/internal/identity-carry/';

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const mark = z.object({ moveId: z.string().min(1), digest }).nullable();
const rows = z.record(z.string(), z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))));
const ended = z.array(z.object({ kind: z.string(), value: z.string(), issuer: z.string(), ended_at: z.string(), recorded_at: z.string() }));

const ANSWERS = {
  read: z.object({
    rows, digest, empty: z.boolean(), marks: z.object({ arrived: mark, left: mark }), ended, sites: z.array(z.string()),
  }).refine((r) => r.empty === Object.values(r.rows).every((of) => of.length === 0), 'empty and rows disagree'),
  look: z.object({ unchanged: z.boolean(), digest: digest.optional() }),
  replace: z.object({ scopes: z.array(z.object({ scopeId: z.string(), digest })).length(1) }),
  append: z.object({}).strict(),
  clear: z.object({}).strict(),
};

export type SignInRows = z.infer<typeof rows>;
export type EndedSessions = z.infer<typeof ended>;
export type SignInRecords = z.infer<typeof ANSWERS.read>;
/** What the caller expects the store to hold for the scope; anything else found is refused, and nothing written. */
export type SignInExpect =
  | { kind: 'none' }
  | { kind: 'arrived'; moveId: string }
  | { kind: 'left'; moveId: string; digest: string }
  | { kind: 'digest'; digest: string };

export interface SignInRecordsCalls {
  read: Record<never, never>;
  look: { digest: string; leaving?: string };
  replace: { scopes: [{ scopeId: string; moveId: string; expect: SignInExpect; rows: SignInRows }]; ended: EndedSessions };
  append: { ended?: EndedSessions; erased?: string[] };
  clear: { expect: SignInExpect; sessions?: boolean };
}
export type SignInRecordsOp = keyof SignInRecordsCalls;
export type SignInRecordsAnswer<O extends SignInRecordsOp> = z.infer<(typeof ANSWERS)[O]>;

const REASONS = [
  'not-signed', 'method', 'failed', 'invalid', 'not-this-store', 'unknown-table', 'unsupported-value', 'too-large', 'unexpected',
  'changed', 'missing-table', 'missing-column', 'not-stored',
] as const;
const refusal = z.object({ status: z.number(), reason: z.enum(REASONS), detail: z.string() });

/** A refusal of the store, or `no-answer`: what came back is not the platform's module speaking. */
export class SignInRecordsRefused extends ControlPlaneError {
  constructor(status: number, readonly why: (typeof REASONS)[number] | 'no-answer', readonly said: string) {
    super(status, `the app's sign-in records: ${said}`);
  }
}

/** Whether the script answered as one that keeps no such records, or was uploaded before the platform's module. */
export const noSignInAnswer = (e: unknown): boolean => e instanceof SignInRecordsRefused && e.why === 'no-answer';

/** The answer of `op`, or the refusal thrown. What an app itself answered is never quoted: it could name a person. */
export async function signInRecordsAnswer<O extends SignInRecordsOp>(op: O, res: Response): Promise<SignInRecordsAnswer<O>> {
  const text = await res.text().catch(() => '');
  let said: unknown;
  try {
    said = JSON.parse(text);
  } catch {
    said = undefined;
  }
  if (res.ok) {
    const answer = ANSWERS[op].safeParse(said);
    if (answer.success) return answer.data as SignInRecordsAnswer<O>;
  } else if (res.headers.get('content-type')?.startsWith('application/problem+json')) {
    const refused = refusal.safeParse(said);
    if (refused.success && refused.data.status === res.status) throw new SignInRecordsRefused(res.status, refused.data.reason, refused.data.detail);
  }
  // The gateway's own words for a script that is down, as `reach` reports one it could not call.
  if (res.status >= 502 && res.status <= 504) throw new ControlPlaneError(res.status, `app unreachable during sign-in-records ${op}: ${res.status}`);
  throw new SignInRecordsRefused(409, 'no-answer', `the script answered ${res.status}, and not as one that can hand them over`);
}
