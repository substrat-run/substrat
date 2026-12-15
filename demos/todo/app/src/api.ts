/**
 * The auth seam — the only part of this client a person writes.
 *
 * Everything else lives in `api.generated.ts`: the types are the entities'
 * `fields`, the methods are the `http` declarations, and `pnpm lint:client`
 * re-emits both from `spec/model.ts`. That file used to be written here by hand,
 * and it drifted — the app could not page and could not search for two releases
 * after the model declared both, with nothing red anywhere.
 *
 * What is left is genuinely NOT in the model: which identity a request carries.
 * That is the session cookie, set by the relying-party flow the server mounts —
 * so there is no header to add, only `credentials: 'same-origin'` to send it.
 * Who that is, signing in, switching user and signing out are `<sub-user-menu>`'s
 * (`src/elements.tsx`): switching user is a real sign-in at the issuer, which is how
 * the permission model becomes visible — the same screen, a different answer, and no
 * filtering anywhere in the app.
 */
import { createClient, type Paged } from './api.generated.js';

export { ApiError, reads } from './api.generated.js';
// What a page calls beside them, so that it imports from this one file.
export { act, useLive } from '@substrat-run/app-client/react';
export type { Invite, Item, List, Owner, Paged, Share, TodoClient } from './api.generated.js';

/**
 * `errorMessage` is left at its default on purpose: this vertical's `app.onError`
 * answers `{ error }` (see `src/routes.ts`), which is the first shape the default
 * reads. An app that changes its envelope overrides it here rather than being
 * guessed at — the error body is the one part of the surface the model does not
 * declare.
 */
export const api = createClient({
  fetch: (input, init) => fetch(input, { credentials: 'same-origin', ...init }),
});

/** A paged read followed to its end: for a screen that is wrong on a partial answer. */
export async function walk<T>(first: Paged<T>): Promise<T[]> {
  const out = [...first.entries];
  let next = first.next;
  while (next) {
    const page = await api.follow<T>(next);
    out.push(...page.entries);
    next = page.next;
  }
  return out;
}
