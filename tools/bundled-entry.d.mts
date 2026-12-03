/** Types for `bundled-entry.mjs`: an entry bundled the way `substrat push` bundles it — memoized per entry. */
export function bundledEntry(main: string, options?: { nodeCompat?: boolean }): Promise<Uint8Array>;
