/**
 * What a promote says of an install it did not move onto the new version: the copy its script
 * serves was carried away, one end cannot carry a copy, a later promote or a bind reached it first,
 * or its move stopped and it is served as it was. The plane's `reason` says why, and what is so for
 * that reason alone. One sentence for the toast after a promote that landed
 * (`promotedToast`) and for the failed one that names the same installs (the 409 the worker
 * forwards), so a person reads the same words either way. No imports: the worker and the page
 * both take it.
 */
export interface NotMovedInstall {
  scopeId: string;
  reason: string;
  /** A later promote or a bind reached it first: no copy was carried away, and the reason says it all. */
  overtaken?: boolean;
  /** Its move stopped, no copy was carried away: it is served as it was, and the reason says what to do. */
  intact?: boolean;
}

export function notMovedSentence(s: NotMovedInstall): string {
  if (s.overtaken) return `Install ${s.scopeId} was not moved onto this version: ${s.reason}.`;
  if (s.intact) return `Install ${s.scopeId} was not moved onto the new version: ${s.reason}. The installs that could move did.`;
  return (
    `Install ${s.scopeId} was not moved onto the new version: ${s.reason}. The installs that could move did. ` +
    'It keeps running on the version it had. Platform staff see it on an ops row.'
  );
}

/** The installs a promote's answer names as not moved, read off its body (a 409's included), or none. */
export function notMovedIn(body: unknown): NotMovedInstall[] {
  const parsed = typeof body === 'string' ? safeParse(body) : body;
  const list = (parsed as { installsNotMoved?: unknown } | null)?.installsNotMoved;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (x): x is NotMovedInstall => typeof (x as NotMovedInstall)?.scopeId === 'string' && typeof (x as NotMovedInstall)?.reason === 'string',
  );
}

/** What a promote's answer warns of, read off its body (a 409's included), or none. */
export function promoteWarningsIn(body: unknown): string[] {
  const parsed = typeof body === 'string' ? safeParse(body) : body;
  const list = (parsed as { warnings?: unknown } | null | undefined)?.warnings;
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
}

function safeParse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
