# @substrat-run/elements

Web components for a vertical's screens, built so a project gets a table that is good and
looks like *its* theme without writing either. Seven components so far, dogfooded in
`demos/todo/app` (`#/table`, and its header). Still `0.x`: a minor release may change an
element's attributes or slots.

## What's in it

- **`<sub-entity-table>`** — the rows of one paged read: views, server-side sort, equality
  filters, a search mode, Previous / Next paging with a rows-per-page picker (or `paging="more"`),
  a selection with bulk actions, and the actions a row allows. `queryToParams` /
  `queryFromParams` put its query in a URL and read it back; `column-picker` (opt-in) lets the
  person show, hide and reorder columns, kept per browser with `layout-key`. Give it
  a `source` (`{ read(query), follow, search? }` — the generated client's read, `follow` and
  the entity's search read), `columns` and `actions`. It tells a 403 wall from an empty list
  and "no matches" from both, keeps the rows when one action is refused, re-reads when an
  action finds the view stale (409/404), follows `next` on "Load more", and drops `priority` 3,
  then 2 columns while the table is wider than its frame. Cells are typed (`kind`), or drawn by
  `render` (Lit) or `mount` (a light-DOM element, for React or Vue). Every word it shows or
  announces is replaceable (`labels`, typed `EntityTableLabels`) and resolves through Web
  Awesome's translation registry by the table's `lang` (`registerEntityTableLabels('sv', {…})`),
  reusing the words Web Awesome already has (`columns`, `rowsPerPage`, …); the same `lang`
  formats its numbers and dates.
- **`<sub-filter-bar>`** (import `@substrat-run/elements/filter-bar`) — the views, equality filters and
  search of a read, bound to a `TableQuery`; the table's own toolbar, usable beside a table or a board.
  It keeps no query: it draws the one it is given and sends the next (`sub-filter-change`) for whoever
  holds the state to apply. `FilterBarModel` is its logic with no DOM.
- **`<sub-activity>`** (import `@substrat-run/elements/activity`, not the root) — one record's timeline,
  newest first: what happened, when and by whom. The app's own read is a function; a name is drawn only
  when that read sends one, and an entry without one reads "Someone". With `comment(text)` on the source
  there is a comment box; the app stores the comments. `ActivityModel` is its logic with no DOM.
- **`context-menu` on `<sub-entity-table>`** (its menu loads from `@substrat-run/elements/row-menu` on first use) — the
  row's own actions at a right-click, the menu key or a long touch press, with the browser's menu kept on
  links, inputs and selected text; a danger action asks first.
- **`<sub-chart>`** and **`<sub-stat-tile>`** (import `@substrat-run/elements/chart`, `/stat-tile`, not the
  root) — a bar, line or donut chart and a number tile, drawn without a charting library. The app's own aggregate
  is a function; values stay decimal strings; the same numbers are always a table; series differ by more
  than colour; a chart past its limits says so instead of dropping points.
- **`<sub-attachments>`** (import `@substrat-run/elements/attachments`, not the root) — one record's
  files: list, upload through a link the app mints, preview for a fixed list of safe types, remove.
  The app's list route and mint operation are given as functions; hiding a control is a courtesy and
  the server decides. `AttachmentsModel` is its logic with no DOM.
- **`<sub-entity-detail>`** (import `@substrat-run/elements/entity-detail`, not the root) — one
  record's read view: its fields as label/value pairs in the table's kinds and formatting, its related
  lists as embedded tables, and the table's `RowAction`s on it. Loading, not found, not allowed and
  failed read as four different things; a link goes through the one safe-address rule. `EntityDetailModel`
  is its logic with no DOM.
- **`<sub-kanban>`** — cards in columns, moved between states by drag or keyboard. The card
  lifts and tilts as it is picked up, a gap opens where it will land and the others slide
  aside; columns the lifecycle refuses (`canDrop`) dim and say so; WIP limits warn, or refuse
  with `strict`. Space / arrows / Space moves a card by keyboard, every step announced, and
  `moveTo` makes the same move from a menu. `move` persists it optimistically and rolls back
  on failure. With `actions`, each card has a menu at its "More actions" button, a right-click
  or the keyboard, as a table's row does. Cards are drawn by `renderCard` (Lit) or `mount` (React, Vue). A column may
  carry a `colour` (a dot before its label, and `--sub-kanban-column-accent`);
  `--sub-kanban-column-grow: 1` lets a few columns fill a wide board. `sortable="false"` is for
  a board that keeps no order within a column: a card lands where the given order puts it, and
  no reorder is offered. Every word it shows or announces is replaceable (`labels`, typed
  `KanbanLabels`), and resolves through Web Awesome's translation registry by the board's
  `lang` (`registerKanbanLabels('sv', {…})`), so one `lang` translates its own words and the Web
  Awesome components inside it.
  Not yet, each seen on one or two of Trello, GitHub Projects, Linear, Jira and monday.com:
  dragging several selected cards at once (GitHub, Jira), swimlanes (GitHub, Linear, Jira),
  collapsing a column (Trello, Linear, Jira), reordering columns by drag (Trello), hiding
  empty columns (Linear), and virtualising a very long column — every card is drawn today.
- **`<sub-date-input>`** — a date, a date and time, or a range, typed or picked from a calendar
  popover (Web Awesome's date picker is Pro; this is on its free `wa-popup`). `type="date|datetime|range"`;
  reads a typed date in the page's language and as ISO, and offers `min`/`max`, the week's first day,
  and the instant of a datetime. Form-associated, and the ARIA date-picker dialog: a grid with the
  arrow, Home/End and PageUp/PageDown keys. Its logic is `date-input-model.ts`, with no DOM.
- **`<sub-reference-picker>`** — a searchable combobox for a reference field (a task's list, an
  order's customer). It reads a table's `source` (`read`, `follow`, optionally `search`, and `get`
  for the label of a value not loaded), reads as you type, pages on scroll and shows the row's
  label, so a form needs no `wa-select` with every row loaded. Form-associated (`name`, `required`,
  reset), and the ARIA combobox pattern: focus stays in the field, `aria-activedescendant`, a live
  region for "3 results". `ReferencePickerModel` is its logic with no DOM.
- **`<sub-entity-form>`** — a form for one entity from a list of fields: text, long text, number, money,
  switch, choice, date (`<sub-date-input>`) and reference (`<sub-reference-picker>`). It refuses an
  empty required field and a bad number before sending, puts the server's `errors: [{ path, message }]`
  on the fields they name, says a 403 is a wall, and on a 412 offers the latest while keeping what was
  typed. A create sends every field and empties for the next; an edit sends only what changed.
  `EntityFormModel` is its logic with no DOM.
- **`<sub-app-shell>`** (import `@substrat-run/elements/app-shell`, its logic from `/app-shell-model`; neither is in the root import, so an app that imports the root pays nothing for `wa-page` and `wa-drawer`) — the frame of an app, on Web Awesome's `wa-page`: a header with the app's
  name and `<sub-user-menu>`, the navigation (`items`: `id`, `label`, `href`, optional `group`) as a
  sidebar or, with `layout="top"`, in the header, and the page inside `<main>`. On a narrow screen the
  navigation is a menu button that opens it in a drawer. The current item follows the location and
  carries `aria-current`; the header, navigation and page are landmarks, and the first Tab stop skips
  to the page. Its words are `labels` (`AppShellLabels`, `registerAppShellLabels`). `currentItem`,
  `groupItems` and `placementOf` are its logic with no DOM.
- **`<sub-user-menu>`** — the account menu: who is signed in, your own items (slotted
  `<wa-dropdown-item>`s), then "Switch user" and "Sign out", which it owns because it knows
  the auth endpoints (`/api/auth/*`). Every built-in part is a slot with a default, and
  `sub-sign-out` / `sub-switch-user` are cancelable. Signed out it draws "Sign in"; before
  the first session read it draws an empty circle, never "Sign in". `show="avatar|name|email"`.
  Its words are `labels` (`UserMenuLabels`), resolved by `lang` like the table's
  (`registerUserMenuLabels`).
- **`<sub-avatar>`** — the same identity without a menu: picture or initials (by grapheme,
  coloured by principal), optionally the name or email beside it. Reads the session itself,
  or draws the `session` property you hand it.
- **`<sub-assistant>`** — a conversation with an assistant: the transcript and the box to type
  in, and no chrome, so it goes in a dialog, a drawer or a palette. The host keeps the
  `AssistantModel`, and injects a source that yields the protocol's events. It loads no Web
  Awesome component, so an app on another stack only maps its colours onto the tokens.
- **`SessionStore` / `sessionAt(url)`** — the session read both share: once per URL per
  page, re-read when the tab comes back into view, and a failed refresh never signs
  anybody out on screen.
- **`EntityTableModel`** — everything above that is not drawing, with no DOM in it, so a
  second renderer (React Native, later) gets the same answers from the same code.
- **Themes** — `themes/base.css` is Web Awesome's default theme (the `--wa-*` tokens);
  `themes/ledger.css` (dense, flat, cool) and `themes/atelier.css` (warm, serif headings,
  roomy) are classes over it. A theme is token values only — no selectors into components.

## Using it

```sh
npm install @substrat-run/elements
```

```ts
import '@substrat-run/elements';
import '@substrat-run/elements/themes/base.css';
import '@substrat-run/elements/themes/ledger.css';
// <html class="sub-theme-ledger">, plus `wa-dark` for dark mode
```

The package root registers every element, and a bundler cannot remove them. An app that uses only
some imports those by subpath: `@substrat-run/elements/assistant`, `/avatar`, `/user-menu`,
`/entity-table`, `/kanban`, `/date-input`, `/reference-picker` or `/entity-form`. `/assistant-model`, `/entity-table-model`, `/kanban-model`, `/date-input-model`, `/reference-picker-model`, `/entity-form-model` and `/session` carry the helpers with
no element.

## How it is built

[Lit](https://lit.dev) elements on [Web Awesome](https://webawesome.com)'s free, MIT core:
its controls (`wa-button`, `wa-callout`, `wa-spinner`) inside, and its tokens for every
style, so an element follows any Web Awesome-shaped theme with no theme code of its own.
`src/internal/substrat-element.ts` is Web Awesome 3.14.0's base element, copied — upstream
marks it internal and leaves it out of the package's `exports` — with each change from
upstream listed in its header. Web Awesome's data grid, date picker, theme builder and
patterns are Pro; this package uses none of them.
