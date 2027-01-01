import type { PlatformActorId, PrincipalId, TenantId } from './ids.js';
import { SUPERVISED_SCOPE_CLASS } from './manifest.js';
import { reviewLine } from './review-text.js';

/**
 * What a move from one version to another asks a person to acknowledge, and the part of it no SQL
 * shows: the Durable Object classes.
 *
 * The promote gate compares two digests. Every review used to work out its own answer from the
 * diffs it could itemise, so a change the digest covers and a diff does not (a class added, a
 * registry field no diff lists) was "nothing" in the review and a refusal at the promote. This is
 * the one rule: the hosts' gates, the environment checkpoints, the control plane's review read and
 * every client that shows a review call it.
 */

/** One side of the comparison: a version's id and its two stored digests. */
export interface JudgedVersion {
  id: string;
  permissionDigest: string;
  migrationDigest: string;
}

/** The digest checkpoints a move consumes, named as the acknowledgements that answer them. */
export interface PromotionNeeds {
  permissionChange: boolean;
  migrationChange: boolean;
}

/** `base` is what serves now. Null (a first promote), or the same version again, asks nothing. */
export function promotionNeeds(base: JudgedVersion | null | undefined, incoming: JudgedVersion): PromotionNeeds {
  if (!base || base.id === incoming.id) return { permissionChange: false, migrationChange: false };
  return {
    permissionChange: base.permissionDigest !== incoming.permissionDigest,
    migrationChange: base.migrationDigest !== incoming.migrationDigest,
  };
}

/**
 * Why a version may need a team admin before it is published. `first`: nothing of the app is published
 * yet. `permissions` and `data`: what it asks for, or what it stores and how, differs from what runs.
 * `source`: it was built from another project than what is published. `unknown`: a side could not be read.
 */
export type PublishApprovalKind = 'first' | 'permissions' | 'data' | 'source' | 'unknown';

/**
 * Who approved one version, recorded on the admin row of the call that moved it. The call is the
 * approval: it is given for that version alone, and nothing is stored that could be used later.
 */
export interface PublishApproval {
  needed: readonly PublishApprovalKind[];
  by: { principal: PrincipalId } | { staff: PlatformActorId };
  /** The team that owns the app, or whose install moved. */
  team: TenantId;
}

/** The machine-readable `reason` of a publish that was refused for want of an approval. */
export const PUBLISH_APPROVAL_REASONS = {
  /** An owner or admin of the team has to publish it. `needed` says why. */
  needed: 'publish_approval_needed',
  /** Whether that is so, or whether this person is one, could not be answered. */
  unanswered: 'publish_approval_unanswered',
} as const;

/**
 * The app's sign-in store (`IdentityDO`) is used by only one of the version served and the incoming one, on a
 * script with installs. `new`: the script never had it, so it starts empty. `returning`: an earlier version
 * used it, so it holds what it held then. `left`: the served version uses it and the incoming one does not.
 */
export interface SignInStoreChange {
  store: 'new' | 'returning' | 'left';
  /** The other classes the served version binds and the incoming one does not. None of them is known to hold sign-in. */
  dropped: string[];
}

/**
 * What a release says of {@link SignInStoreChange}: a warning, which refuses nothing. It is read before the
 * release and after it, so it never says "the served version".
 */
export function signInStoreWarning({ store, dropped }: SignInStoreChange): string {
  const names = dropped.map(reviewLine).join(', ');
  const also = dropped.length > 0 ? `; the version it replaces uses ${names} and this one does not` : '';
  if (store === 'left') {
    return `The version this one replaces keeps sign-in in IdentityDO and this one does not, so nobody can sign in with the records it has${also}. ` +
      "The records stay on the app's script, and a later version that uses IdentityDO reads them again.";
  }
  const held = store === 'new'
    ? 'This version keeps sign-in in IdentityDO, which starts empty for the installs already here. Nobody signed in before is known in it'
    : 'This version keeps sign-in in IdentityDO, which the version it replaces does not use. It holds what an earlier version left there, and nobody added since is known in it';
  return `${held}${also}. After the release, save Identity in the dashboard for each install: that gives it its sign-in settings. ` +
    'It does not bring back its owner or anyone else who had access.';
}

/** The Durable Object classes a version declares over another's. */
export type StoreClassDiff =
  | {
      known: true;
      added: string[];
      removed: string[];
      /** The same classes, declared in another order or more than once. The migration digest covers that too. */
      relisted: boolean;
      /** Set by the control plane, which alone knows the installs and what their script was given. */
      signIn?: SignInStoreChange;
    }
  /** A side recorded no classes, so nothing can say whether one is added. Never "none". */
  | { known: false; unrecorded: 'serving' | 'incoming' | 'both' };

/** `null` is a version that recorded no classes. */
export function storeClassDiff(base: readonly string[] | null, incoming: readonly string[] | null): StoreClassDiff {
  if (base === null || incoming === null) {
    return { known: false, unrecorded: base !== null ? 'incoming' : incoming !== null ? 'serving' : 'both' };
  }
  const added = [...new Set(incoming)].filter((c) => !base.includes(c));
  const removed = [...new Set(base)].filter((c) => !incoming.includes(c));
  return {
    known: true,
    added,
    removed,
    relisted: added.length === 0 && removed.length === 0 && JSON.stringify(base) !== JSON.stringify(incoming),
  };
}

export interface StoreClassNote {
  kind: 'added' | 'removed' | 'note';
  /** The class the note is about, made safe to show; null when it is about none in particular. */
  className: string | null;
  text: string;
}

/**
 * The class half of a review, in the words every reader shows: the terminal, the console, the
 * dashboard and, through the terminal's text, the approvals pane. Empty only when the classes are
 * known, unchanged, and nothing else is left unexplained.
 *
 * `classes` is absent from a control plane that does not report them, which is "not known" too.
 * `unexplained` is set when the migration digest moved and the SQL diff shows nothing.
 * A class name is the pusher's text, so it goes through `reviewLine`.
 */
export function storeClassNotes(classes: StoreClassDiff | null | undefined, unexplained: boolean): StoreClassNote[] {
  if (!classes) {
    return [{ kind: 'note', className: null, text: 'Durable Object classes: not known. This control plane does not report them, so a class may be added or removed.' }];
  }
  if (!classes.known) {
    const who = {
      serving: 'The serving version did not record its classes',
      incoming: 'The incoming version did not record its classes',
      both: 'Neither version recorded its classes',
    }[classes.unrecorded];
    return [{ kind: 'note', className: null, text: `Durable Object classes: not known. ${who}, so a class may be added or removed.` }];
  }
  const notes: StoreClassNote[] = [
    ...classes.added.map(reviewLine).map((c) => ({ kind: 'added' as const, className: c, text: `Durable Object class ${c} is added. A class cannot be taken back once it has been served.` })),
    ...classes.removed.map((raw) => ({
      kind: 'removed' as const,
      className: reviewLine(raw),
      // Track B: the supervisor class is not harmless to drop. Its storage stays, but the scopes a
      // facet holds stop answering under a version without it, so the control plane refuses such a
      // promote while any lives in one (`facetScopesWithoutClassRefusal`).
      text: raw === SUPERVISED_SCOPE_CLASS
        ? `Durable Object class ${reviewLine(raw)} is no longer declared. A version without the class cannot serve scopes that live in facets: ` +
          'their data stays, but they would stop answering, so this promote is refused while any install lives in a facet. ' +
            'Keep substrat.entry.scopes (or substrat.handWrittenEntry.scopes): "new-supervised" in package.json and push again; moving installs back out of their facets is done by platform staff.'
        : `Durable Object class ${reviewLine(raw)} is no longer declared. A class that has been served is not taken back: it stays on the app's script with what it stores.`,
    })),
  ];
  if (classes.signIn) notes.push({ kind: 'note', className: null, text: signInStoreWarning(classes.signIn) });
  if (classes.relisted) notes.push({ kind: 'note', className: null, text: 'The same Durable Object classes are declared in another order. None is added or removed.' });
  if (notes.length === 0 && unexplained) {
    notes.push({
      kind: 'note',
      className: null,
      text: 'The migration digest changed, and neither the SQL nor the Durable Object classes shown here say why: a migration may be missing from the incoming version, or their order changed. Compare the two versions in the repository.',
    });
  }
  return notes;
}
