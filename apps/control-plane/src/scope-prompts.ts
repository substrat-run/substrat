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
  drain(ask: Record<string, unknown>, rec: Scope, prune?: unknown): Promise<Response>;
  /**
   * K-74: why NO scope's ask for its outbox prune can be granted now, from the control plane's own setting alone, or null.
   * Asked before the record is read, so a refusal that is the same for every scope costs no directory call.
   */
  pruneRefusal(): string | null;
}

/**
 * The line the door writes when a binding names no app: its props are absent, which an upload never
 * leaves them, so the script's bindings were written without them since (a settings write cannot carry
 * them). Every drain ask from that script is refused until it is pushed again. `app` is the app to push:
 * the one the directory has the named scope on record as, since the binding cannot say. It is null where
 * `record` is not `read`: `none` (no such scope in that tenant), `unreadable`, or `not-asked` (no valid ids).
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
    // One line, so a binding that lost its props is seen: the scope it was asked for and that scope's app, never
    // anything else. The record is read for the line alone, on this refusal alone: it never changes the answer.
    const ids = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    const t = tenantId.safeParse(ids.tenantId);
    const s = scopeId.safeParse(ids.scopeId);
    let app: string | null = null;
    let record: 'read' | 'none' | 'unreadable' | 'not-asked' = 'not-asked';
    if (t.success && s.success) {
      try {
        const rec = await deps.record(t.data, s.data);
        const own = rec !== undefined && rec.id === s.data && rec.tenantId === t.data;
        record = own ? 'read' : 'none';
        if (own) app = rec.vertical ?? null;
      } catch {
        record = 'unreadable';
      }
    }
    console.warn(
      JSON.stringify({
        message: SCOPE_PROMPT_NO_APP,
        app,
        record,
        tenantId: t.success ? t.data : null,
        scopeId: s.success ? s.data : null,
      }),
    );
    return refuse('unavailable', 'this binding names no app, so the control plane cannot tell who asks');
  }
  const { namedScopeId: _named, exports: _exports, prune, ...ask } = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const t = tenantId.safeParse(ask.tenantId);
  const s = scopeId.safeParse(ask.scopeId);
  if (!t.success || !s.success) return refuse('validation_failed', 'tenantId and scopeId (ULIDs) are required');
  // K-74: an ask for the outbox prune that the setting refuses for every scope is answered before the directory is read: no
  // record, no audited read, and nothing that says whether the scope exists. The scope hears only its own refusal.
  // Only where the ask carries no drain work (both phases literally false, as the scope's own ask does): one that also asks for
  // work is answered as before, so the work is not lost with the refusal.
  if (prune !== undefined && ask.events === false && ask.platformRequests === false) {
    const refused = deps.pruneRefusal();
    if (refused !== null) return Response.json({ pruneHandOff: { refused } });
  }
  let rec: Scope | undefined;
  try {
    rec = await deps.record(t.data, s.data);
  } catch {
    return refuse('unavailable', 'the scope could not be read; ask again');
  }
  if (!rec || rec.id !== s.data || rec.tenantId !== t.data || rec.vertical !== props.data.app) {
    return refuse('forbidden', `not a scope of '${props.data.app}' in that tenant`);
  }
  // K-74: a scope's ask for its outbox prune is honoured through this door alone: it is taken off the ask here, and
  // handed on beside it, so the route's own body never carries one.
  return prune === undefined ? deps.drain(ask, rec) : deps.drain(ask, rec, prune);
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
