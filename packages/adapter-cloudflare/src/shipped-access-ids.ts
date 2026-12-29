import { substratError } from '@substrat-run/contracts';
import { SHIPPED_ACCESS_IDS_MAX } from '@substrat-run/kernel';

/**
 * The ids of one access-log shipment, checked before any is deleted (`deleteShippedAccessLog`, K-24): at
 * least one, at most `SHIPPED_ACCESS_IDS_MAX`, each a non-empty string. Returns the batch's last id, which the
 * egress entry names as `upToId`.
 */
export function shippedAccessIds(ids: readonly string[]): string {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > SHIPPED_ACCESS_IDS_MAX || ids.some((id) => typeof id !== 'string' || id.length === 0)) {
    throw substratError('validation_failed', `ids must be 1 to ${SHIPPED_ACCESS_IDS_MAX} access-log ids, got ${Array.isArray(ids) ? ids.length : typeof ids}`);
  }
  return ids.reduce((max, id) => (id > max ? id : max));
}
