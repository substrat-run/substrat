/**
 * What an import of a backup does to a store's settings, said before it runs (D-100).
 *
 * A store's settings travel with its data: a restore replaces the documents with the backup's, and a
 * backup with none leaves the store with none, every namespace back at the driver's default (a search
 * index is off until a team sets it again). So before the confirm the page lists, per store, what the
 * restore will leave switched off or changed. Pure, so a node test holds each sentence: the page
 * reads the running release's namespaces and the live documents from the plane (one list call per
 * store) and the backup's rows from the uploaded file, and passes them here.
 *
 * Four warnings, and none when the backup and the live store agree byte for byte:
 *
 * - `no-settings-table`: the backup carries a dump of the store that holds no settings table (it
 *   predates the settings, or the store was never set), and settings are set live. A store the backup
 *   carries no dump of at all is left as it is by the restore, data and settings alike, so it is no
 *   warning;
 * - `namespace-missing`: the backup holds a settings table but none for a namespace that is set live;
 * - `document-differs`: the backup holds another document than the live one for a namespace;
 * - `release-takes-none`: the store's running release takes no namespace, so none of the backup's
 *   settings is acted on. Two cases read the same to the team. A release that records no settings
 *   fact gets the stage without the settings table (the drop rule), and the store holds no documents
 *   after the restore. A release that records an empty list gets the table with its rows, which the
 *   store keeps and exports, and acts on none of.
 *
 * The plane answers the drop rule's case after the restore too, as `settingsDropped`
 * ({@link settingsDroppedSentence}); the empty list's case is not dropped, so it is not named there.
 */
import { STORE_SETTINGS_COLUMNS, STORE_SETTINGS_TABLE } from '@substrat-run/contracts';

/** One store of the live app: the namespaces its running release takes, each with the document set now. */
export interface LiveStoreSettings {
  readonly binding: string;
  /** Empty when the running release takes no settings, or records no settings fact at all. */
  readonly namespaces: ReadonlyArray<{ readonly namespace: string; readonly document: string | null }>;
}

/** One store of the uploaded backup, as its dump carries it. */
export interface BackupStoreDump {
  readonly binding: string;
  readonly tables: ReadonlyArray<{ readonly name: string; readonly columns: readonly string[]; readonly rows: ReadonlyArray<readonly unknown[]> }>;
}

export type RestoreSettingsWarningReason = 'no-settings-table' | 'namespace-missing' | 'document-differs' | 'release-takes-none';

export interface RestoreSettingsWarning {
  readonly binding: string;
  /** The namespace the warning is about; `null` for one about the whole store. */
  readonly namespace: string | null;
  readonly reason: RestoreSettingsWarningReason;
  /** The sentence a person reads. */
  readonly message: string;
}

/** The backup's documents of one store by namespace, or `null` when its dump holds no settings table. */
function backupDocumentsOf(store: BackupStoreDump): ReadonlyMap<string, unknown> | null {
  const table = store.tables.find((t) => t.name === STORE_SETTINGS_TABLE);
  if (!table) return null;
  const [namespaceColumn, documentColumn] = STORE_SETTINGS_COLUMNS.map((name) => table.columns.indexOf(name));
  const documents = new Map<string, unknown>();
  if (namespaceColumn === undefined || documentColumn === undefined || namespaceColumn < 0 || documentColumn < 0) return documents;
  for (const row of table.rows) {
    const namespace = row[namespaceColumn];
    if (typeof namespace === 'string') documents.set(namespace, row[documentColumn]);
  }
  return documents;
}

/** What the restore of `backup` over the live app does to each store's settings. Empty when nothing changes. */
export function restoreSettingsWarnings(live: readonly LiveStoreSettings[], backup: readonly BackupStoreDump[]): RestoreSettingsWarning[] {
  const warnings: RestoreSettingsWarning[] = [];
  for (const store of live) {
    const { binding } = store;
    const dump = backup.find((b) => b.binding === binding);
    // The restore loads only the stores the backup carries; the others keep their data and settings.
    if (!dump) continue;
    const documents = backupDocumentsOf(dump);
    if (store.namespaces.length === 0) {
      if (documents !== null && documents.size > 0) {
        warnings.push({
          binding,
          namespace: null,
          reason: 'release-takes-none',
          message: `The store ${binding} takes no settings, so the settings in the backup are not applied.`,
        });
      }
      continue;
    }
    const setNow = store.namespaces.filter((n) => n.document !== null);
    if (documents === null) {
      if (setNow.length > 0) {
        warnings.push({
          binding,
          namespace: null,
          reason: 'no-settings-table',
          message:
            `The backup holds no settings for the store ${binding}. After the restore, its settings (${setNow.map((n) => n.namespace).join(', ')}) ` +
            'are back at the driver’s default, and stay so until someone sets them again.',
        });
      }
      continue;
    }
    for (const { namespace, document } of store.namespaces) {
      const stored = documents.get(namespace);
      if (stored === undefined) {
        if (document !== null) {
          warnings.push({
            binding,
            namespace,
            reason: 'namespace-missing',
            message: `The backup holds no ${namespace} settings for the store ${binding}, which are set now. After the restore they are back at the driver’s default.`,
          });
        }
      } else if (stored !== document) {
        warnings.push({
          binding,
          namespace,
          reason: 'document-differs',
          message:
            document === null
              ? `The backup sets ${namespace} for the store ${binding}, which is not set now. The restore sets it.`
              : `The backup holds other ${namespace} settings for the store ${binding} than the ones set now. The restore replaces them with the backup’s.`,
        });
      }
    }
  }
  return warnings;
}

/**
 * What a finished restore says of the stores whose settings it left out, or `null` when it left none out.
 * The plane lists every store it staged without the settings table, whether or not the backup held
 * settings for it, so only the stores whose dump has settings rows are named: nothing else was lost.
 */
export function settingsDroppedSentence(settingsDropped: readonly string[] | undefined, backup: readonly BackupStoreDump[]): string | null {
  const lost = (settingsDropped ?? []).filter((binding) => {
    const dump = backup.find((b) => b.binding === binding);
    return dump !== undefined && (backupDocumentsOf(dump)?.size ?? 0) > 0;
  });
  if (lost.length === 0) return null;
  return (
    `The settings in the backup were not applied for ${lost.length === 1 ? 'the store' : 'the stores'} ${lost.join(', ')}, ` +
    `because ${lost.length === 1 ? 'it takes' : 'they take'} no settings.`
  );
}
