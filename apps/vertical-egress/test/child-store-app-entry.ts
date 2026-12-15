import { defineScopeDO } from '../../../packages/adapter-cloudflare/src/scope-do.js';
import { CloudflareScopeHost } from '../../../packages/adapter-cloudflare/src/host.js';
import { STORE_PROOF_CONFIRM_PATH, storeProofConfirmBody } from '@substrat-run/contracts';
import {
  SCOPE_TYPE_CLINIC_ROLE,
  SCOPE_TYPE_MODULES,
  SCOPE_TYPE_PERMISSIONS,
  SCOPE_TYPE_READ_NOTE,
  SCOPE_TYPE_RECORD_ROLE,
  SCOPE_TYPE_STORE,
} from '../../../packages/contract-tests/src/scope-types-module.js';

/**
 * The deployed app of child-store-hop.workerd.test.ts: a host with no control plane over its own
 * scope objects, as a pushed app has, and host code that calls a child's store the way an app does.
 * It binds no store and holds no runner, so the store door's only way out is the platform path.
 */
export const ScopeDO = defineScopeDO([...SCOPE_TYPE_MODULES], {}, { permissions: SCOPE_TYPE_PERMISSIONS });

type Ask =
  | { do: 'provision'; tenantId: string; scopeId: string; owner: string; parentScopeId?: string }
  /** Check, mint, call in a child, as `door.storeCall` with `child` makes it. */
  | { do: 'child'; tenantId: string; parent: string; child: string; person: string; operation: string }
  /** Code that skips the host's door and writes its own call, with a proof it made up. */
  | { do: 'raw'; body: unknown };

const hostFor = (env: { SCOPE: DurableObjectNamespace }) => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, permissions: SCOPE_TYPE_PERMISSIONS });
  for (const mod of SCOPE_TYPE_MODULES) host.registerModule(mod);
  return host;
};

const roles = [SCOPE_TYPE_CLINIC_ROLE, SCOPE_TYPE_RECORD_ROLE].map((key) => ({ key, permissions: [SCOPE_TYPE_READ_NOTE], source: 'vertical' as const }));

export default {
  async fetch(request: Request, env: { SCOPE: DurableObjectNamespace }): Promise<Response> {
    // The router's ask whether a proof is live, answered by the host as vertical-host's route does.
    if (new URL(request.url).pathname === STORE_PROOF_CONFIRM_PATH) {
      const { scopeId, ...proof } = storeProofConfirmBody.parse(await request.json());
      const confirmed = await hostFor(env).storeProofConfirmLocal(scopeId, proof).then(() => true, () => false);
      return confirmed ? Response.json({ confirmed }) : new Response(null, { status: 403 });
    }
    const ask = (await request.json()) as Ask;
    if (ask.do === 'raw') {
      return fetch('https://store.substrat.internal/invoke', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(ask.body),
      });
    }
    const host = hostFor(env);
    try {
      if (ask.do === 'provision') {
        return Response.json(
          await host.provisionScopeLocal({
            tenantId: ask.tenantId as never,
            scopeId: ask.scopeId as never,
            owner: ask.owner as never,
            roles,
            ownerRoleKey: ask.parentScopeId ? SCOPE_TYPE_RECORD_ROLE : SCOPE_TYPE_CLINIC_ROLE,
            ...(ask.parentScopeId ? { scopeType: 'record', parentScopeId: ask.parentScopeId as never } : {}),
          }),
        );
      }
      const caller = { parentScopeId: ask.parent as never, actor: { kind: 'person' as const, principal: ask.person as never } };
      const child = await host.getChildScope(caller, ask.tenantId as never, ask.child as never);
      const minted = (await child.invoke('scope-type/mint', { binding: SCOPE_TYPE_STORE, operation: ask.operation })) as never;
      const store = await host.getChildScopeStore(caller, ask.tenantId as never, ask.child as never, SCOPE_TYPE_STORE);
      return Response.json({ result: await store.invoke(ask.operation, { by: 3 }, (minted as { proof: never }).proof) });
    } catch (error) {
      const e = error as { code?: string; message?: string };
      return Response.json({ thrown: { code: e.code, message: e.message } }, { status: 500 });
    }
  },
};
