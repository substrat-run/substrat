/**
 * One list as a Markdown checklist: what `GET /api/lists/:listId/export.md` answers
 * (`src/export-routes.ts`, a route of todo's own, #3523).
 *
 * It reads through the caller's own stub, so `todo/list-items` checks `list:contribute` on the
 * list exactly as it does for the app: a person who cannot reach the list gets the same refusal.
 */
import { LIST_PAGE_MAX } from '@substrat-run/contracts';
import type { ScopeStub } from '@substrat-run/kernel';

interface ItemPage {
  entries: { text: string; done: number }[];
  nextCursor: string | null;
  total: number;
}

export interface ChecklistOptions {
  /** Items asked for per page. Defaults to the platform's ceiling. */
  pageSize?: number;
  /** Pages walked before the export stops and says how many items it left out. */
  pages?: number;
}

/** `- [x]` for a done item, `- [ ]` for one left, in the order the items were added. */
export async function listChecklist(
  scope: Pick<ScopeStub, 'invoke'>,
  listId: string,
  { pageSize = LIST_PAGE_MAX, pages = 25 }: ChecklistOptions = {},
): Promise<string> {
  const lines: string[] = [];
  let cursor: string | null = null;
  let total = 0;
  for (let page = 0; page < pages; page++) {
    const result: ItemPage = await scope.invoke<ItemPage>('todo/list-items', {
      listId,
      limit: pageSize,
      ...(cursor ? { cursor } : {}),
    });
    total = result.total;
    for (const item of result.entries) lines.push(`- [${item.done ? 'x' : ' '}] ${item.text.replace(/\s+/g, ' ')}`);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  if (cursor) {
    const left = total - lines.length;
    lines.push('', `<!-- ${left} more items are not in this export -->`);
  }
  return `${lines.join('\n')}\n`;
}
