/**
 * Cloudflare's "this script takes too long to start": validation error 10021 with the message
 * "Script startup exceeded CPU time limit".
 *
 * The limit is on processor time, which differs from one upload to the next, so a script close to it
 * is refused once and accepted unchanged a moment later. That is the one refusal of an upload worth
 * asking again about. Error 10021 is also what a script that THROWS at import is answered with, and
 * that one is refused every time, so the message is read and not only the code.
 */

import type { DeployVerticalFn } from './deploy.js';
import { DeployUploadError } from './deploy.js';

/** How long a refused upload waits before each new try: one wait per try, so two tries at most. */
export const STARTUP_RETRY_WAITS_MS: readonly number[] = [2_000, 5_000];

/** Whether a runtime's answer to an upload (its raw body) says the script took too long to start. */
export function saysStartupTooSlow(body: string): boolean {
  let errors: unknown;
  try {
    errors = (JSON.parse(body) as { errors?: unknown } | null)?.errors;
  } catch {
    return false;
  }
  return Array.isArray(errors) && errors.some(
    (e: { code?: unknown; message?: unknown } | null) =>
      e?.code === 10021 && typeof e.message === 'string' && /^(Error: )?Script startup exceeded CPU time limit/.test(e.message),
  );
}

export const isStartupTooSlow = (e: unknown): boolean => e instanceof DeployUploadError && e.startupTooSlow;

/** What the app's owner is told: the cause and what to do, and nothing of the platform's own. */
export const STARTUP_TOO_SLOW =
  'the app takes too long to start. Cloudflare limits the processor time an app may use before its first request, ' +
  'and refused this version (error 10021). To make it start faster, build large schemas and tables on first use ' +
  'instead of at import, and bundle one copy of each library';

/**
 * `deploy`, asked again when the script took too long to start: the same upload, at most once per
 * entry of `waits`. Any other failure is thrown at once. Only the upload is repeated: nothing the
 * caller does before or after it runs twice, and a refused upload changed nothing, so each try starts
 * from the same state.
 *
 * `mayRetry` is asked after the wait. False stops, and the refusal is thrown: the script may have been
 * given a newer version meanwhile, which this older upload must not replace.
 */
export function retryingSlowStartup(
  deploy: DeployVerticalFn,
  opts: {
    waits?: readonly number[];
    /** Told of each refusal that is followed by a wait, before the wait. */
    onRefused: (refusal: { error: unknown; attempt: number; attempts: number; waitMs: number }) => void;
    mayRetry: () => Promise<boolean>;
  },
): DeployVerticalFn {
  const waits = opts.waits ?? STARTUP_RETRY_WAITS_MS;
  return async (ref, bundle, inPlace) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await deploy(ref, bundle, inPlace);
      } catch (error) {
        const waitMs = waits[attempt - 1];
        if (waitMs === undefined || !isStartupTooSlow(error)) throw error;
        opts.onRefused({ error, attempt, attempts: waits.length + 1, waitMs });
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        if (!(await opts.mayRetry().catch(() => false))) throw error;
      }
    }
  };
}
