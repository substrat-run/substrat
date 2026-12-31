import type { OpsFailureEntry, Page } from '@substrat-run/contracts';
import type { Api } from './api';

type OpsFailuresQuery = NonNullable<Parameters<Api['listOpsFailures']>[0]>;

const PAGE = 20;

/**
 * What a `/failures/…` address names: one row by its id (`row/<id>`), or the rows under a reference. Kept
 * apart because a reference may be an id's own shape. The staff failure mail writes both.
 */
export function failureLink(detail: string | undefined): { row?: string; reference?: string } {
  if (!detail) return {};
  return detail.startsWith('row/') ? { row: detail.slice('row/'.length) } : { reference: detail };
}

/**
 * A page of failures, newest first, or the one row named. The list's cursor is a row's id and exclusive, and
 * every id is as long as every other, so nothing sorts between a row and its id with a character after it:
 * the page of one that ends there is that row, or a stranger when the row is no longer kept.
 */
export async function failurePage(
  api: Pick<Api, 'listOpsFailures'>,
  filter: OpsFailuresQuery,
  row: string | undefined,
): Promise<Page<OpsFailureEntry>> {
  if (!row) return api.listOpsFailures({ limit: PAGE, ...filter });
  const page = await api.listOpsFailures({ ...filter, limit: 1, cursor: `${row}0` });
  return { entries: page.entries.filter((e) => e.id === row), nextCursor: null };
}
