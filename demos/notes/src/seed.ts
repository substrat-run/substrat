/**
 * The pair the plugin runs in — harness code, so `node:*` is fine here and never in module code.
 *
 * Two verticals, each on its own host, as each is its own deployment in production: Todo with
 * its seeded cast, and Notes installed in the SAME tenant with nobody in it. The local broker
 * stands in for the platform hop between them, so a call from Notes arrives at Todo's peer
 * door as `notes`, admitted by the binding its install made to Todo for the contracts Notes uses
 * (`bindNotes`) and nothing else: Todo names no plugin.
 *
 * Nobody is seated in Notes. Its scope starts empty and stays that way until a person signs in
 * and Todo says who they are.
 *
 * The broker also carries a call Todo makes AS a person (#3161). What answers for it is the
 * platform layer in front of Notes' scopes, which locally is this harness: Notes' client id, and
 * its person contract's door for the token the call carries (`servePeople`). The same goes the
 * other way (D-96): a call Notes makes as a person is answered in front of Todo's scopes, by Todo's
 * client id and its own directory (`serveOwner`), and holds to reads.
 */
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  createLocalVerticalBroker,
  type LocalDelegatedAnswer,
  type LocalVerticalClient,
} from '@substrat-run/adapter-sqlite/vertical-broker';
import { principalId, scopeId, type ScopeId, type SubjectShredReceipt, type TenantId } from '@substrat-run/contracts';
import { holdDependents, reachDependents, ulid } from '@substrat-run/kernel';
import type { DevOwnerDelegated, DevPeople } from '@substrat-run/dev-issuer';
import { DEV_PROVIDER } from '@substrat-run/demo-todo/src/personas.js';
import { bindNotes, buildHost as buildTodoHost, seed as seedTodo, type World as TodoWorld } from '@substrat-run/demo-todo/src/seed.js';
import { notesManifest } from './manifest.js';
import { NOTEPAD_CONTRACT, notesModel } from '../spec/model.js';
import { MODULES, ROLES, permissions } from './provision.js';
import { NOTES_CLIENT_ID, TODO_CLIENT_ID } from './delegations.js';

export { DEV_PROVIDER };

/** Notes' host over `dir`. */
export function buildHost(dir: string): SqliteScopeHost {
  const host = new SqliteScopeHost({ dir, permissions });
  for (const m of MODULES) host.registerModule(m);
  return host;
}

/**
 * Install Notes in Todo's home tenant. Each host keeps its own directory, so the tenant is
 * created here under the id Todo gave it: one tenant, two apps.
 */
export async function installNotes(
  host: SqliteScopeHost,
  world: Pick<TodoWorld, 'staff' | 'tenant'>,
  scope: ScopeId = scopeId.parse(ulid()),
): Promise<{ tenantId: TenantId; scopeId: ScopeId }> {
  const { staff, tenant } = world;
  await host.admin.registerIdentityPool(staff, { provider: DEV_PROVIDER, topology: 'central', tenantId: null });
  await host.admin.createTenant(staff, { id: tenant, slug: `notes-${tenant.slice(-6).toLowerCase()}`, name: 'Todo' });
  await host.admin.grantEntitlement(staff, tenant, notesManifest.entitlementKey as string);
  await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: 'notes' });
  await host.admin.activateScope(staff, tenant, scope);
  for (const role of ROLES) await host.admin.defineRole(staff, tenant, role);
  return { tenantId: tenant, scopeId: scope };
}

export interface Pair {
  todo: SqliteScopeHost;
  notes: SqliteScopeHost;
  world: TodoWorld;
  /** The one scope of Notes: the plugin, installed in Todo's home tenant. */
  node: { tenantId: TenantId; scopeId: ScopeId };
  /** Calls out as that scope of Notes, and as nothing else. */
  peer: LocalVerticalClient;
  /** Calls out as Todo's scope `node`: the master, calling its plugin. */
  todoClientFor(node: { tenantId: TenantId; scopeId: ScopeId }): LocalVerticalClient;
  /**
   * Answer calls made for a person with `people`, Notes' door for its ONE scope `node`. Until
   * this is called, every such call is refused.
   */
  servePeople(people: Pick<DevPeople, 'delegated'>, node: Pair['node']): void;
  /**
   * Answer calls Notes makes for a person with `owner`, Todo's door for its ONE scope `node` (D-96).
   * Until this is called, every such call is refused.
   */
  serveOwner(owner: DevOwnerDelegated, node: Pair['node']): void;
}

/** The hosts over `dir`, and the broker between them. Seeds nothing. */
export function buildPair(
  dir: string,
): Pick<Pair, 'todo' | 'notes' | 'todoClientFor' | 'servePeople' | 'serveOwner'> & {
  peerFor(node: Pair['node']): LocalVerticalClient;
  /** Route Todo's scope `todo`'s use of the notepad to Notes' install `notes`, as installing Notes binds it hosted (D-89). */
  routeNotepad(todo: Pair['node'], notes: ScopeId): Promise<void>;
} {
  const todo = buildTodoHost(join(dir, 'todo'));
  const notes = buildHost(join(dir, 'notes'));
  let served: { people: Pick<DevPeople, 'delegated'>; node: Pair['node'] } | undefined;
  let owner: { door: DevOwnerDelegated; node: Pair['node'] } | undefined;
  const broker = createLocalVerticalBroker(
    { todo, notes },
    {
      notes: {
        clientId: NOTES_CLIENT_ID,
        // D-89: what Todo's calls naming the notepad map their members through, as Notes' model offers them.
        offers: notesModel.offers ?? {},
        async delegated({ token, caller, target }): Promise<LocalDelegatedAnswer> {
          // The door admits a person into the one scope it serves, and `devPeople` does not know
          // which scope the broker resolved: a call for any other is refused here, before the token.
          if (!served || target.tenantId !== served.node.tenantId || target.scopeId !== served.node.scopeId) {
            return { admitted: false, reason: 'not-served' };
          }
          const answer = await served.people.delegated({ token, callerVertical: caller.vertical, install: caller.scopeId });
          if ('refused' in answer) return { admitted: false, reason: answer.refused };
          return {
            admitted: true,
            principal: answer.caller.principal,
            scope: answer.scope,
            // D-89 part C: keys delegated through a contract Notes offers, for the install bound here for it.
            ...(answer.bound ? { bound: answer.bound } : {}),
            actor: answer.actor,
            roles: answer.roles,
          };
        },
      },
      todo: {
        clientId: TODO_CLIENT_ID,
        async delegated({ token, caller, target }): Promise<LocalDelegatedAnswer> {
          // Todo's door, too, admits a person into the one scope it serves.
          if (!owner || target.tenantId !== owner.node.tenantId || target.scopeId !== owner.node.scopeId) {
            return { admitted: false, reason: 'not-served' };
          }
          const answer = await owner.door.delegated({ token, callerVertical: caller.vertical });
          if ('refused' in answer) return { admitted: false, reason: answer.refused };
          return { admitted: true, ...answer };
        },
      },
    },
  );
  return {
    todo,
    notes,
    peerFor: (node) => broker.clientFor({ vertical: 'notes', ...node }),
    routeNotepad: (todo, notes) => broker.setBinding({ vertical: 'todo', ...todo }, 'notes', notes, [NOTEPAD_CONTRACT]),
    todoClientFor: (node) => broker.clientFor({ vertical: 'todo', ...node }),
    servePeople: (people, node) => void (served = { people, node }),
    serveOwner: (door, node) => void (owner = { door, node }),
  };
}

/** A fresh pair: Todo's world seeded, Notes installed beside it. */
export async function seedPair(dir: string): Promise<Pair> {
  const { peerFor, routeNotepad, ...pair } = buildPair(dir);
  const world = await seedTodo(pair.todo);
  const node = await installNotes(pair.notes, world);
  // Todo admits this install by its binding for the contracts Notes uses, never by name.
  await bindNotes(pair.todo, world, node.scopeId);
  // And Todo reaches Notes by its own use of the notepad, bound to this install, never by name.
  await routeNotepad({ tenantId: world.tenant, scopeId: world.scope }, node.scopeId);
  return { ...pair, world, node, peer: peerFor(node) };
}

/**
 * Erase a person at Todo, as the platform does when the master erases someone (K-63, #3624): the
 * subject is shredded in Todo's scope, then Notes' door is asked to remove the person's login and
 * seat rows, the roles seated for them and their logins' links. Hosted, the control plane finds the
 * dependents from each scope's running version and asks each one's `/internal/people/erase`; here
 * the pair knows its one dependent, and the local platform calls its door directly. What Notes
 * answered is on the receipt; a door that throws is `outstanding` there, and kept in Todo's
 * directory until the scheduled pass reaches it.
 */
export async function eraseAtTodo(
  pair: Pick<Pair, 'todo' | 'world' | 'node'>,
  people: Pick<DevPeople, 'erase'>,
  subject: string,
): Promise<SubjectShredReceipt> {
  const { staff, tenant, scope } = pair.world;
  const notes = [{ vertical: 'notes', scopeId: pair.node.scopeId }];
  // Owed before anything is erased, as the control plane holds it.
  await holdDependents({ admin: pair.todo.admin, actor: staff, tenantId: tenant, subjectId: subject, dependents: notes });
  const receipt = await pair.todo.admin.shredSubject(staff, tenant, scope, subject);
  const dependents = await reachDependents({
    admin: pair.todo.admin,
    actor: staff,
    tenantId: tenant,
    subjectId: subject,
    dependents: notes,
    erase: (_dependent, principal) => people.erase(principalId.parse(principal)),
  });
  return { ...receipt, dependents };
}
