/**
 * What the dev issuer lets each app of the pair do for a person at the other (`--delegations`):
 * Todo here (#3161), and Notes at Todo (D-96), read off each app's own manifest so the two cannot
 * drift. Hosted, the dashboard delivers the same declarations to the team's auth-server, keyed by
 * app; locally there is no place registry, so each app's OIDC client id is its slug: what
 * `substrat serve --peer` signs each app in as, and what each side's `devLogin` signs in as in the
 * pair's suites.
 */
import { offerDelegations } from '@substrat-run/contracts';
import type { DevDelegation } from '@substrat-run/dev-issuer';
import { todoManifest } from '@substrat-run/demo-todo/src/manifest.js';
import { notesManifest } from './manifest.js';

export const NOTES_CLIENT_ID = 'notes';
export const TODO_CLIENT_ID = 'todo';

/**
 * `other` is the client of the pair's other app. A declaration naming a contract (D-89, row 14) names no
 * app: hosted, the dashboard delivers it to each install bound for the contract; in the pair the one
 * install bound for it is the other app's (`bindNotes`), so locally the grant is that client's.
 */
const grantsAt = (host: string, declared: typeof notesManifest.delegations, other: string): DevDelegation[] => {
  // The issuer takes one grant per (host, actor): entries for the same client are one grant, their keys together.
  const byActor = new Map<string, { permissions: Set<string>; channels?: Set<NonNullable<DevDelegation['channels']>[number]> }>();
  for (const d of declared ?? []) {
    const actor = d.actor ?? other;
    const held = byActor.get(actor) ?? { permissions: new Set<string>() };
    for (const k of d.permissions) held.permissions.add(k);
    if (d.channels) for (const c of d.channels) (held.channels ??= new Set()).add(c);
    byActor.set(actor, held);
  }
  return [...byActor].map(([actor, g]) => ({
    host,
    actor,
    permissions: [...g.permissions],
    ...(g.channels ? { channels: [...g.channels] } : {}),
  }));
};

/**
 * What a call made for a person may carry here: the delegation Notes' offer of the notepad implies (D-89
 * part C), the keys an install bound here for `@notes/notepad@1` whose use is as the person may carry for
 * that person. Notes declares no delegation of its own, so this is the whole of it; a declared one would
 * be read with it.
 */
export const NOTES_DELEGATIONS = [
  ...(notesManifest.delegations ?? []),
  ...offerDelegations(notesManifest.delegations ?? [], notesManifest.offers ?? []),
];

export const DELEGATIONS: DevDelegation[] = [
  ...grantsAt(NOTES_CLIENT_ID, NOTES_DELEGATIONS, TODO_CLIENT_ID),
  ...grantsAt(TODO_CLIENT_ID, todoManifest.delegations, NOTES_CLIENT_ID),
];
