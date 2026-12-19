/**
 * The startup memory past which a push warns. Cloudflare's own limit is on processor time, which no
 * measurement before the upload predicts exactly: this repo's workers it refused left 77 MB or more on
 * the heap, and the same ones start well inside the limit at 36 to 48 (`tools/worker-startup.mjs`).
 */
export const STARTUP_HEAP_WARN_MB = 60;

/** What a push says of an app close to Cloudflare's startup limit, or null. It never refuses the push. */
export function startupHeapWarning(heapMB: number | undefined): string | null {
  if (heapMB === undefined || heapMB <= STARTUP_HEAP_WARN_MB) return null;
  return (
    `this app's code holds ${Math.round(heapMB)} MB of JavaScript heap once it is loaded. Over ${STARTUP_HEAP_WARN_MB} MB, Cloudflare may ` +
    'refuse it because starting takes too much processor time (error 10021). Build large schemas and tables on first ' +
    'use instead of at import, and bundle one copy of each library'
  );
}
