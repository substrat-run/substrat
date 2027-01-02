/** What storage many versions declare, in one read of their stored manifests, shared by both adapters. */
import { storedDeployManifest, substratError, z } from '@substrat-run/contracts';
import type { SwitchSql } from './system-switch.js';

/** How many versions one call reads. More is refused: a caller with more asks again, and no list is cut. */
export const VERSIONS_STORAGE_MAX = 100;

const bindings = z.array(z.object({ type: z.string(), name: z.string() }));
const holdsNoPeople = storedDeployManifest.shape.holdsNoPeople;

export interface VersionStorage {
  readonly versionId: string;
  /** Null where no such version is on record. */
  readonly verticalSlug: string | null;
  /** The type and name of each binding, and what the version said holds no people. Null where it is not known: never "nothing declared". */
  readonly storage: { readonly bindings: z.infer<typeof bindings>; readonly holdsNoPeople?: z.infer<typeof holdsNoPeople> } | null;
}

const parsed = (json: unknown): unknown => {
  try {
    return typeof json === 'string' ? JSON.parse(json) : undefined;
  } catch {
    return undefined;
  }
};

/** Refuses more ids than one call reads. A host whose directory answers over RPC asks it first: an error's code does not cross. */
export function assertVersionsStorageAsk(versionIds: readonly string[]): void {
  if (versionIds.length > VERSIONS_STORAGE_MAX) {
    throw substratError('validation_failed', `at most ${VERSIONS_STORAGE_MAX} versions are read in one call, not ${versionIds.length}`);
  }
}

/** One answer per id, in the order asked. Each row is found by its key, and the rest of a manifest is not handed on. */
export function versionsStorageOf(db: SwitchSql, versionIds: readonly string[]): VersionStorage[] {
  assertVersionsStorageAsk(versionIds);
  const rows = db.all(
    `SELECT asked.value AS id, v.vertical_slug,
            CASE WHEN json_valid(v.manifest_json) THEN json_extract(v.manifest_json, '$.bindings') END AS bindings,
            CASE WHEN json_valid(v.manifest_json) THEN json_extract(v.manifest_json, '$.holdsNoPeople') END AS holds_no_people
       FROM json_each(?) asked LEFT JOIN vertical_versions v ON v.id = asked.value
      ORDER BY asked.key`,
    JSON.stringify(versionIds),
  );
  return rows.map((row) => {
    const bound = bindings.safeParse(parsed(row['bindings']));
    // A word that does not read makes the whole version unknown, as its manifest would be.
    const word = row['holds_no_people'] === null ? undefined : holdsNoPeople.safeParse(parsed(row['holds_no_people']) ?? null);
    return {
      versionId: row['id'] as string,
      verticalSlug: (row['vertical_slug'] as string | null) ?? null,
      storage: bound.success && word?.success !== false ? { bindings: bound.data, ...(word?.data ? { holdsNoPeople: word.data } : {}) } : null,
    };
  });
}
