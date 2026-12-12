/**
 * K-58 step 6 (#3374): the control plane's half of a script's drain ask over a binding that names its
 * app (contracts' `scope-prompts.ts`): what the `ScopePrompts` entrypoint admits, and the setting that
 * gives scripts the binding.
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
 * Answer one ask. Refused unless the scope is on record in the tenant it names, as an instance of the
 * app the binding names. A record that could not be read is a 503, which every caller retries: a
 * broker would take any other refusal as final.
 */
export async function answerScopePrompt(deps: ScopePromptDeps, request: Request): Promise<Response> {
  if (request.method !== 'POST' || new URL(request.url).pathname !== SCOPE_PROMPT_PATH) return refuse('not_found', 'this door answers a drain ask and nothing else');
  const props = scopePromptsProps.safeParse(deps.props);
  if (!props.success) return refuse('unavailable', 'this binding names no app, so the control plane cannot tell who asks');
  const body: unknown = await request.json().catch(() => null);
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
 * The uploader's option, given only when the setting names a service the way a Worker is named. Blank
 * is unset; a malformed name binds nothing and says so once.
 */
export function scopePromptsUploadOptions(env: { SCOPE_PROMPTS_SERVICE?: string }): { scopePrompts?: { service: string } } {
  const service = env.SCOPE_PROMPTS_SERVICE?.trim();
  if (!service) return {};
  if (/^[a-z0-9][a-z0-9-]*$/.test(service)) return { scopePrompts: { service } };
  if (!refusalLogged) {
    refusalLogged = true;
    console.warn('No pushed script is given the drain door: SCOPE_PROMPTS_SERVICE is not a Worker service name.');
  }
  return {};
}

let refusalLogged = false;
