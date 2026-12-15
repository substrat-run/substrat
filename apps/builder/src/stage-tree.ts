import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HELD_SOURCE_UNRESOLVED, type SourceSnapshot } from '@substrat-run/contracts';

/** Where the image keeps the platform checkout's files by content (`held-store.mjs`, builder.Dockerfile). */
export const HELD_STORE = '/workspace/held';

/**
 * Replaces the tree at `root` with `snapshot`, keeping only the repository's own `.git`. A held file
 * (#4196) is copied from `held/<sha256>` and its content hashed again first, so the tree staged is
 * byte for byte the one the same snapshot sent inline would stage. Every held file is judged before
 * anything is removed; one the store does not hold, or holds with other content, refuses the whole
 * tree in `HELD_SOURCE_UNRESOLVED`'s words, which is what tells the client to send it inline.
 */
export function stageTree(root: string, snapshot: SourceSnapshot, held: string = HELD_STORE): void {
  const unresolved: string[] = [];
  let named = 0;
  for (const file of snapshot.files) {
    if (file.sha256 === undefined) continue;
    named++;
    const stored = join(held, file.sha256);
    if (!existsSync(stored) || createHash('sha256').update(readFileSync(stored)).digest('hex') !== file.sha256) unresolved.push(file.path);
  }
  if (unresolved.length > 0) {
    throw new Error(
      `${HELD_SOURCE_UNRESOLVED} ${unresolved.length} of the ${named} files this push named by content (${unresolved.slice(0, 3).join(', ')}${unresolved.length > 3 ? ', …' : ''}), ` +
        'so it cannot build the tree; sending it again with every file inline builds it.',
    );
  }
  // Replacing a tree includes deletions; keep only the repository's own control directory.
  for (const entry of readdirSync(root)) {
    if (entry !== '.git') rmSync(join(root, entry), { recursive: true, force: true });
  }
  for (const file of snapshot.files) {
    const path = join(root, file.path);
    mkdirSync(dirname(path), { recursive: true });
    if (file.sha256 !== undefined) copyFileSync(join(held, file.sha256), path);
    else writeFileSync(path, Buffer.from(file.base64!, 'base64'));
    chmodSync(path, file.executable ? 0o755 : 0o644);
  }
}
