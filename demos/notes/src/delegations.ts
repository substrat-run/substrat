/**
 * What the dev issuer lets each app of the pair do for a person at the other (`--delegations`):
 * Todo here (#3161), and Notes at Todo (D-96), read off each app's own manifest so the two cannot
 * drift. Hosted, the dashboard delivers the same declarations to the team's auth-server, keyed by
 * app; locally there is no place registry, so each app's OIDC client id is its slug: what
 * `substrat serve --peer` signs each app in as, and what each side's `devLogin` signs in as in the
 * pair's suites.
 */
import type { DevDelegation } from '@substrat-run/dev-issuer';
import { todoManifest } from '@substrat-run/demo-todo/src/manifest.js';
import { notesManifest } from './manifest.js';

export const NOTES_CLIENT_ID = 'notes';
export const TODO_CLIENT_ID = 'todo';

const grantsAt = (host: string, declared: typeof notesManifest.delegations): DevDelegation[] =>
  (declared ?? []).map((d) => ({
    host,
    actor: d.actor,
    permissions: [...d.permissions],
    ...(d.channels ? { channels: [...d.channels] } : {}),
  }));

export const DELEGATIONS: DevDelegation[] = [
  ...grantsAt(NOTES_CLIENT_ID, notesManifest.delegations),
  ...grantsAt(TODO_CLIENT_ID, todoManifest.delegations),
];
