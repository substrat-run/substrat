/**
 * K-58 step 6 (#3374): the control plane's half of a script's drain ask over a binding that names its
 * app (contracts' `scope-prompts.ts`): what the `ScopePrompts` entrypoint admits, and the uploader option
 * that gives every script the binding.
 */
import { scopeId, scopePromptsProps, tenantId, type Scope, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { SCOPE_PROMPT_PATH } from '@substrat-run/contracts/wire-headers';
import { refuse } from './problem.js';

export interface ScopePromptDeps {
  /** The binding's props, as the uploader set them. */
  readonly props: unknown;
  /** The directory's record of the scope. Throws when it could not be read. */
  record(tenantId: TenantId, scopeId: ScopeId): Promise<Scope | undefined>;
  /** The route's own answer (`drainScopeAnswer`), for a scope this door admitted. */
  drain(ask: Record<string, unknown>, rec: Scope): Promise<Response>;
}

/**
 * The line the door writes when a binding names no app: its props are absent, which an upload never
 * leaves them, so the script's bindings were written without them since (a settings write cannot carry
 * them). Every drain ask from that script is refused until it is pushed again.
 */
export const SCOPE_PROMPT_NO_APP = 'scope-prompts refused a drain ask: its binding names no app (no props); push the script again';

/**
 * Answer one ask. Refused unless the scope is on record in the tenant it names, as an instance of the
 * app the binding names. A record that could not be read is a 503, which every caller retries: a
 * broker would take any other refusal as final.
 */
export async function answerScopePrompt(deps: ScopePromptDeps, request: Request): Promise<Response> {
  if (request.method !== 'POST' || new URL(request.url).pathname !== SCOPE_PROMPT_PATH) return refuse('not_found', 'this door answers a drain ask and nothing else');
  const props = scopePromptsProps.safeParse(deps.props);
  const body: unknown = await request.json().catch(() => null);
  if (!props.success) {
    // One line, so a binding that lost its props is seen: the scope it was asked for, never anything else.
    const ids = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    const t = tenantId.safeParse(ids.tenantId);
    const s = scopeId.safeParse(ids.scopeId);
    console.warn(
      JSON.stringify({
        message: SCOPE_PROMPT_NO_APP,
        tenantId: t.success ? t.data : null,
        scopeId: s.success ? s.data : null,
      }),
    );
    return refuse('unavailable', 'this binding names no app, so the control plane cannot tell who asks');
  }
  const { namedScopeId: _named, exports: _exports, ...ask } = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const t = tenantId.safeParse(ask.tenantId);
  const s = scopeId.safeParse(ask.scopeId);
  if (!t.success || !s.success) return refuse('validation_failed', 'tenantId and scopeId (ULIDs) are required');
  let rec: Scope | undefined;
  try {
    rec = await deps.record(t.data, s.data);
  } catch {
    return refuse('unavailable', 'the scope could not be read; ask again');
  }
  if (!rec || rec.id !== s.data || rec.tenantId !== t.data || rec.vertical !== props.data.app) {
    return refuse('forbidden', `not a scope of '${props.data.app}' in that tenant`);
  }
  return deps.drain(ask, rec);
}

/**
 * The uploader's option: the door to this Worker. `SCOPE_PROMPTS_WORKER` is its name, which an
 * environment's wrangler.jsonc states (a name, not a switch); `SCOPE_PROMPTS_SERVICE`, the secret it
 * replaces, is read only where the var is absent, so an environment that has not stated its line yet
 * keeps what it had. A name that is missing or not a Worker service name binds nothing and says so once;
 * every script then asks with the shared credential, as one whose kernel does not read the door always does.
 */
export function scopePromptsUploadOptions(env: { SCOPE_PROMPTS_WORKER?: string; SCOPE_PROMPTS_SERVICE?: string }): { scopePrompts?: { service: string } } {
  const fromOldSecret = env.SCOPE_PROMPTS_WORKER === undefined && env.SCOPE_PROMPTS_SERVICE !== undefined;
  const service = (env.SCOPE_PROMPTS_WORKER ?? env.SCOPE_PROMPTS_SERVICE)?.trim();
  if (service && /^[a-z0-9][a-z0-9-]*$/.test(service)) {
    // Never silent: which source named the door, once an isolate, so the log says what an environment that
    // has not stated its line binds. The value is a Worker's name, not a credential.
    if (fromOldSecret && !oldSecretLogged) {
      oldSecretLogged = true;
      console.warn(JSON.stringify({ substrat: 'scope-prompts-door', source: 'SCOPE_PROMPTS_SERVICE', service }));
    }
    return { scopePrompts: { service } };
  }
  if (!refusalLogged) {
    refusalLogged = true;
    console.warn('No pushed script is given the drain door: SCOPE_PROMPTS_WORKER does not name this Worker.');
  }
  return {};
}

let refusalLogged = false;
let oldSecretLogged = false;
