/**
 * What the suites that spend the control plane's signed calls share (`signed-platform.test.ts`,
 * `signed-arguments.test.ts`): a signed proof for one door call, the scope it is spent on, and the two
 * refusals the supervisor answers with.
 */
import { env } from 'cloudflare:test';
import { platformActorId, principalId, scopeId, tenantId, type ScopeDumpTable, type ScopeId, type SignedPlatformProof, type TenantId } from '@substrat-run/contracts';
import { importWireSigningKey, signWireEnvelope } from '@substrat-run/contracts/wire-signing';
import { ulid } from '@substrat-run/kernel';
import { OWNER_ROLE_KEY } from './fixture/module.js';
import { PLATFORM_ROLES } from './fixture/platform-module.js';
import { PLATFORM_APP, platformHost, SIGNED_RELAY_AUDIENCE, type SignedRelayEnv } from './fixture/worker.js';

export const e = env as unknown as SignedRelayEnv;
export const owner = principalId.parse(ulid());
export const host = platformHost(e.SIGNED_RELAY_SCOPE);

export interface Call {
  readonly method: 'GET' | 'POST';
  readonly target: string;
  readonly body?: string;
}

export interface Change {
  readonly iss?: 'platform' | 'router';
  readonly tenantId?: string;
  readonly scopeId?: string;
  readonly aud?: string;
  /** What the door received as the body, where it differs from what was signed. */
  readonly bodyReceived?: string;
}

/** The door call `call` to scope `s` of tenant `t`, signed as the control plane signs one, with any one fact changed. */
export async function signed(t: string, s: string, call: Call, change: Change = {}): Promise<SignedPlatformProof> {
  const iss = change.iss ?? 'platform';
  const body = call.body ?? '';
  const issued = await signWireEnvelope(await importWireSigningKey(iss === 'platform' ? e.SIGNED_PLATFORM_PRIVATE : e.SIGNED_RELAY_ROUTER_PRIVATE), {
    iss,
    kind: 'call',
    aud: change.aud ?? SIGNED_RELAY_AUDIENCE,
    tenantId: change.tenantId ?? t,
    scopeId: change.scopeId ?? s,
    // The control plane's call names no app; the router's names the one it calls.
    ...(iss === 'router' ? { vertical: PLATFORM_APP } : {}),
    // Away from the peer invocation, both issuers' call carries the platform caller row.
    actor: 'platform' as const,
    method: call.method,
    target: call.target,
    body,
  });
  return { envelope: issued.header, signature: issued.signature, body: change.bodyReceived ?? body, method: call.method, target: call.target };
}

export const exportCall = (s: string): Call => ({ method: 'GET', target: `/internal/export?scopeId=${s}` });
export const deleteCall = (t: string, s: string): Call => ({ method: 'POST', target: '/internal/delete-scope', body: JSON.stringify({ scopeId: s, tenantId: t }) });
export const post = (target: string, body: unknown): Call => ({ method: 'POST', target, body: JSON.stringify(body) });

/** A table holding each cell JSON has no form for, which a signed body carries tagged (`jsonTables`). */
export const CELLS: ScopeDumpTable = {
  name: 'fixture_cells',
  ddl: 'CREATE TABLE fixture_cells (id TEXT PRIMARY KEY, v)',
  columns: ['id', 'v'],
  rows: [['bytes', new Uint8Array([0, 1, 255])], ['infinite', Infinity], ['integer', 9007199254740993n], ['text', 'plain']],
  objects: [],
};

/** A provisioned scope, pinned by the platform's own call (its first invoke) unless `pinned` is false. */
export async function freshScope(pinned = true): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  if (pinned) await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'first' });
  return { t, s };
}

export const FOR_NOW = /refused for now: it carries no version 2 signature of the control plane/;
export const FINALLY = /refused: the control plane's call was not signed for it at this scope/;

