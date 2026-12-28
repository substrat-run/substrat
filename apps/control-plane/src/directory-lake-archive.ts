/**
 * K-70: the admin archive switch. `on` alone seals; anything else is off, and a value other than `off` is logged when `log` is set.
 * Its own module so the staff read of the switches asks the same reader the pass does, with no log line.
 */
export function directoryLakeAdminArchiveOf(env: { DIRECTORY_LAKE_ADMIN_ARCHIVE?: string }, log = true): boolean {
  const value = env.DIRECTORY_LAKE_ADMIN_ARCHIVE?.trim();
  if (value === 'on') return true;
  if (log && value !== undefined && value !== '' && value !== 'off') {
    console.warn(`directory-lake: DIRECTORY_LAKE_ADMIN_ARCHIVE '${value}' is not on or off; read as off, so admin rows ship as their projection`);
  }
  return false;
}
