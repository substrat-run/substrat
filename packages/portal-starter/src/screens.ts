/**
 * The screens: the one file a vertical rewrites. One entry per line of the concept's
 * Screens section. `render` is a Lit template, so `.prop=${…}` sets an element's property
 * and `@event=${…}` listens to it.
 */
import type { Column, RowAction } from '@substrat-run/elements';
import { html, type TemplateResult } from 'lit';
import { act, api, keptCurrent, reads, shown, tableOf } from './api.js';
import type { Item } from './api.generated.js';

export interface Screen {
  /** The route after `#/`; the first screen answers an empty hash. */
  path: string;
  label: string;
  /** False for a screen reached from another, such as one record: it stays out of the top bar. */
  nav?: boolean;
  render(): TemplateResult;
}

// Module constants on purpose: the table owns its query, and a new `source` starts it over.
const ITEMS = tableOf(api.listItems);
const ITEM_COLUMNS: Column<Item>[] = [
  { key: 'name', label: 'Name', sort: 'name' },
  { key: 'created_at', label: 'Created', kind: 'relative' },
];

/** A value from the hash's query, as in `#/item?id=…`. */
const param = (name: string): string | null => new URLSearchParams(location.hash.split('?')[1] ?? '').get(name);

/**
 * A row opens its record, and a row click does nothing else. An action on one row (tick it,
 * delete it, revoke it) is a row action: `.actions` puts it in the row as a button, and the table
 * runs it and reloads. `row-click` turns row clicks on, and `sub-row-click` carries the row.
 */
const openItem = (event: CustomEvent<{ row: Item }>): void => {
  location.hash = `#/item?id=${encodeURIComponent(event.detail.row.id)}`;
};

/** What a person does to one item, right in its row. */
const ITEM_ACTIONS: RowAction<Item>[] = [
  { id: 'delete', label: 'Delete', tone: 'danger', run: (row) => act(() => api.deleteItem({ id: row.id })) },
];

async function deleteItem(id: string): Promise<void> {
  if (!confirm('Delete this item?')) return;
  try {
    await act(() => api.deleteItem({ id }));
  } catch (err) {
    alert(err instanceof Error ? err.message : String(err));
    return;
  }
  location.hash = '#/items';
}

async function addItem(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const form = event.target as HTMLFormElement;
  try {
    // `act`: every read on the page is asked for again once the write is done, so the table, kept
    // current by `keptCurrent`, shows the new item without being told to.
    await act(() => api.addItem({ name: String(new FormData(form).get('name') ?? '') }));
  } catch (err) {
    alert(err instanceof Error ? err.message : String(err));
    return;
  }
  form.reset();
}

export const screens: Screen[] = [
  {
    path: 'items',
    label: 'Items',
    render: () => html`
      <h1>Items</h1>
      <form class="row" @submit=${addItem}>
        <wa-input name="name" label="Name" required></wa-input>
        <wa-button type="submit" variant="brand">Add</wa-button>
      </form>
      <sub-entity-table ${keptCurrent(reads.listItems({}))} label="Items" empty="Nothing here yet."
        .source=${ITEMS} .columns=${ITEM_COLUMNS} .actions=${ITEM_ACTIONS} row-click @sub-row-click=${openItem}></sub-entity-table>
    `,
  },
  {
    path: 'item',
    label: 'Item',
    nav: false,
    render: () => {
      const id = param('id') ?? '';
      return html`
        <p><a href="#/items">Back to items</a></p>
        ${shown(
          reads.getItem({ id }),
          (item) => html`
            <h1>${item.name}</h1>
            <wa-button variant="danger" @click=${() => deleteItem(item.id)}>Delete</wa-button>
          `,
        )}
      `;
    },
  },
];
