/** A write's outcome, with why the page could not be read again after it (`stale`), or null when it was. */
export type WriteOutcome = { ok: true; stale: string | null } | { ok: false; error: unknown; stale: string | null };

/**
 * One write from a page, and the page read again after it. A write that failed partway may still have
 * changed something (a retire archives before it releases the names), so the page is read again then too:
 * a second try starts from what is there, not from what was shown before the first.
 */
export async function afterWrite(write: () => Promise<unknown>, reread: () => Promise<string | null | void>): Promise<WriteOutcome> {
  let failed: { error: unknown } | null = null;
  try {
    await write();
  } catch (error) {
    failed = { error };
  }
  const stale = (await reread()) ?? null;
  return failed ? { ok: false, error: failed.error, stale } : { ok: true, stale };
}
