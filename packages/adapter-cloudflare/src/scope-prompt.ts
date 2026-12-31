import { PLATFORM_SECRET_HEADER, SCOPE_PROMPT_PATH, SCOPE_PROMPTS_BINDING } from '@substrat-run/contracts/wire-headers';

/**
 * How code in a Durable Object asks the control plane to drain a scope (`/internal/drain-scope`): the
 * scope's own wake, the sweeper's kick and the delivery broker's two asks. One place, so all four
 * leave the shared credential together (K-58 step 6, #3374).
 *
 * Over the binding the uploader gives the script, where it has one: the control plane reads the app
 * off the binding and no credential is sent. A script uploaded without it asks as before, over the
 * control plane's origin with the platform secret its upload injected. Never both: a binding that
 * refuses or fails is the answer, since falling back would bring the credential back for good.
 */
export interface ScopePromptEnv {
  /** The control plane's `ScopePrompts`, bound by the uploader with the app in its props (contracts' `SCOPE_PROMPTS_BINDING`). */
  SUBSTRAT_SCOPE_PROMPTS?: { fetch(url: string, init: RequestInit): Promise<Response> };
  CONTROL_PLANE_URL?: string;
  PLATFORM_SECRET?: string;
}

export type ScopePrompt = (body: unknown, signal?: AbortSignal) => Promise<Response>;

/** How long a scope waits for the control plane to answer a call nobody is waiting on: far past a healthy answer, well inside the alarm's limit. */
export const SCOPE_PROMPT_BOUND_MS = 60_000;

/**
 * One bound over a whole call, its body's read included, with a timer that is cleared when the call ends. The signal
 * goes to the call, and the call is raced as well, so one that ignores its signal is still given up on.
 * `AbortSignal.timeout` is no stand-in: its timer cannot be cleared.
 */
export async function boundedCall<T>(timeoutMs: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const gaveUp = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new Error(`the call to the control plane took over ${timeoutMs} ms`)));
  });
  try {
    return await Promise.race([run(controller.signal), gaveUp]);
  } finally {
    clearTimeout(timer);
  }
}

/** The ask this script can make, or null when it has no control plane to ask. */
export function scopePromptOf(env: ScopePromptEnv): ScopePrompt | null {
  const init = (body: unknown, signal: AbortSignal | undefined, headers: Record<string, string>): RequestInit => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  const door = env[SCOPE_PROMPTS_BINDING];
  if (door) return (body, signal) => door.fetch(`https://control-plane${SCOPE_PROMPT_PATH}`, init(body, signal, {}));
  const { CONTROL_PLANE_URL: origin, PLATFORM_SECRET: secret } = env;
  if (!origin || !secret) return null;
  return (body, signal) => fetch(new URL(SCOPE_PROMPT_PATH, origin), init(body, signal, { [PLATFORM_SECRET_HEADER]: secret }));
}
