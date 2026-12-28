/**
 * A read of every live install of one app, in every tenant, a page at a time, that must not miss one: a
 * push's bound-use checks, and the fleet walk's inventory, which the readiness report judges a key drop and
 * the shared credential's withdrawal by. Each page is a settled read (`ScopeFilter.unsettled` unset),
 * refused while an install is being added. Where the host's install index answers alone it also has a mark
 * (`HostAdmin.appInstallsMark`), read before the first page and after the last: an install that started
 * and landed between two pages, before the cursor and so in neither, moves it.
 *
 * The mark moves on any write to an install of the app, not only a new one, so a busy app's read meets a
 * moved mark more often. The pages are read again, up to {@link INSTALLS_READ_ATTEMPTS} times in all,
 * before the read is refused, and the refusal says it is not a fault. A host with no mark (unset, the
 * shadow value, the SQLite host) reads the pages once, as before.
 */
import { substratError } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import type { PlatformActorId } from '@substrat-run/contracts';

/** How many times the pages are read before a moved mark refuses. */
export const INSTALLS_READ_ATTEMPTS = 3;

/** The refusal when the mark moved on every attempt. */
export function installsChangedRefusal(slug: string, attempts: number = INSTALLS_READ_ATTEMPTS): Error {
  return substratError(
    'unavailable',
    `the installs of app '${slug}' changed while they were read, ${attempts} times in a row; try again. ` +
      'This is not a fault: an install of the app was added or written meanwhile, and an app whose installs ' +
      'are written often is asked to try again more often.',
  );
}

/**
 * Every page `readPages` reads, as one list, read again while the mark moved across it. `readPages` reads
 * from the first page to the last each time it is called, and reads nothing else, so a repeat is harmless.
 */
export async function wholeInstallsOf<T>(
  admin: Pick<HostAdmin, 'appInstallsMark'>,
  actor: PlatformActorId,
  slug: string,
  readPages: () => Promise<T[]>,
  attempts: number = INSTALLS_READ_ATTEMPTS,
): Promise<T[]> {
  for (let attempt = 1; ; attempt++) {
    const before = (await admin.appInstallsMark?.(actor, slug)) ?? null;
    const rows = await readPages();
    if (before === null || (await admin.appInstallsMark!(actor, slug)) === before) return rows;
    if (attempt >= attempts) throw installsChangedRefusal(slug, attempts);
  }
}
