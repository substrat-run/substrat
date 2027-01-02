import { rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { SqliteScopeHost } from '@substrat-run/adapter-sqlite';

/**
 * Closes a host whose directory goes with it, and removes the directory. The last connection to a scope's file writes its
 * log back into it and waits for the disk, over a megabyte for each scope the suite ever opened. With hundreds of them
 * and a busy disk that can be longer than a hook may take, and the file then fails with every test passed. A connection that only
 * reads cannot write the log back, so one is held on each file past the host's own.
 */
export async function closeThrowaway(host: SqliteScopeHost, dir: string): Promise<void> {
  const { scopes } = host as unknown as { scopes: Map<string, { file: string }> };
  const last = [...scopes.values()].map(({ file }) => new Database(file, { readonly: true, fileMustExist: true }));
  // Opened by its first read.
  for (const db of last) db.pragma('schema_version');
  await host.close();
  for (const db of last) db.close();
  rmSync(dir, { recursive: true, force: true });
}
