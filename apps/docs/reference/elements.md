# @substrat-run/elements

Web components for an app's screens: a table of one paged read, an account menu, an avatar,
a conversation with an assistant, and a kanban board. They are [Lit](https://lit.dev) elements on [Web Awesome](https://webawesome.com)'s
free core, styled only through its `--wa-*` tokens, so they follow whatever theme the page sets.
Web components work in React, Vue, Svelte or a plain HTML page, so an app's screens do not
have to be written in any one framework to use them.

```sh
npm install @substrat-run/elements
```

```ts
import '@substrat-run/elements';
import '@substrat-run/elements/themes/base.css';
```

The package is still `0.x`: a minor release may change an element's attributes or slots.

This page is the reference. [Building screens](/elements/) is where to start, with
[framework use](/elements/frameworks), [theming](/elements/theming) and
[Web Awesome's controls](/elements/web-awesome).

## `<sub-app-shell>`

The frame of an app: a header with the app's name and [`<sub-user-menu>`](#sub-user-menu), the
navigation, and the page. Built on Web Awesome's `wa-page`, which owns the layout and the drawer.
Import `@substrat-run/elements/app-shell`: the shell is not part of the package root, because
`wa-page` and `wa-drawer` come with it and the root import cannot be tree-shaken.

```html
<sub-app-shell brand="Orders" id="shell">
  <h1>Items</h1>
</sub-app-shell>
<script type="module">
  document.getElementById('shell').items = [
    { id: 'items', label: 'Items', href: '#/items' },
    { id: 'people', label: 'People', href: '#/people', group: 'Admin' },
  ];
</script>
```

- `items` (a property) is the navigation: `id`, `label`, `href` (a hash, a path, an http(s), mail or phone address; any other, such as `javascript:`, is drawn without a link) and an optional `group` that lists
  items under a heading. `layout` is `side` (a sidebar, the default) or `top` (the items in the
  header). Below `mobile-breakpoint` (`768px`) either becomes a menu button that opens the items in
  a drawer.
- The current item is the one whose `href` is the page's location (the hash a router writes, else
  the path), or the nearest one it sits under: `#/items/42` is in `#/items`. `current` names it
  instead. It carries `aria-current="page"`.
- Slots, each with a default: the page (inside `<main>`), `brand`, `actions` (beside the user menu)
  and `user-menu` (default `<sub-user-menu show="name">`; slot an empty `<span>` to draw none).
- `sub-navigate` is sent when an item is chosen, with `detail.item`; the link still goes.
- **Keyboard and screen reader.** The header, the navigation (named) and the page are landmarks. The first Tab stop is a link past the header to the page. The
  menu button says what it does, and its drawer closes on Escape; choosing an item closes it and
  puts focus on the page.
- **Words.** "Main" (the navigation's name), "Open menu", "Close menu" and "Skip to content" are
  `labels`, a partial `AppShellLabels`, resolved like the user menu's. `registerAppShellLabels('sv',
  {…})` registers them for a language.
- `currentItem`, `groupItems`, `placementOf` and `safeHref` are its logic with no DOM, and
  `import '@substrat-run/elements/app-shell-model'` imports no element, only the shared link rule. Neither is exported from the package root.

## `<sub-user-menu>`

<ElementDemo name="user-menu" />

The account menu in an app's header. It shows who is signed in, opens a menu with your own
items, then "Switch user" and "Sign out".

```html
<sub-user-menu show="name">
  <wa-dropdown-item href="#/settings">Settings</wa-dropdown-item>
</sub-user-menu>
```

- `show` is `avatar` (the default, for a top-right corner), `name` or `email`.
- It reads `/api/me`, the answer vertical-auth's `mountSession` gives (`{ principal, display,
  email }`), and signs in and out through `/api/auth/login` and `/api/auth/logout`. Each URL is
  an attribute (`session-url`, `login-url`, `logout-url`) for an app with other routes. An app
  that already knows who is signed in sets the `session` property instead, and nothing is fetched.
  From React, also set `session-url=""`: React sets a property only after the element is connected.
- Signed out, it shows a "Sign in" button. Before the first read it shows an empty circle, never
  "Sign in".
- Every built-in part is a slot with a default: `trigger`, `header`, `teams`, `switch-user`,
  `sign-out` and `signed-out`. `account-url` adds "Manage account"; `hide-switch-user` drops
  "Switch user".
- `sub-sign-out` and `sub-switch-user` are cancelable: `preventDefault()` keeps the navigation
  from happening, so an app can confirm first or sign out its own way.
- **Words.** "Sign in", "Manage account", "Switch user", "Sign out" and the trigger's accessible
  name ("Account: Ada") are `labels`, a partial `UserMenuLabels`, resolved like the table's
  below. `registerUserMenuLabels('sv', {…})` registers them for a language.

- Someone signed in with no seat here (the session read's `no-access`, below) gets the menu with
  their own name, "Switch user" and "Sign out", and none of your items or teams.

## `<sub-auth-gate>`

The frame between an app and the people using it. It shows its content to someone signed in, and
owns every other case, so the app keeps no signed-out code of its own.

```html
<sub-auth-gate heading="Sales OS" tagline="Your pipeline, deals and forecasts in one place.">
  <my-app></my-app>
</sub-auth-gate>
```

- **`mode="redirect"`** (the default) sends a signed-out visitor straight to sign in, with
  `location.replace`, and back to the same page. While the first read is in flight it shows a
  spinner, never the app and never a sign-in prompt. It draws a screen only where a redirect
  cannot work:
  - **just signed out** (the `sb_signed_out` cookie the logout route sets): "Sign in again", which
    asks the issuer to sign in anew;
  - **no access**, someone signed in with no seat here: who they are, "Use another account",
    "Sign out", and "Ask for access" when `access-url` is set. This needs a session read that tells
    it apart: `workerDoor({ unbound: true })` (a door module's `DOOR`), or `mountSession`'s `unbound`.
    On an unclaimed owner seat reserved for another address it says so, without naming the address
    (`seatReservedDetail`). The door ends such a sign-in on its own page unless the door module sets
    `noAccessPage: false`, which an app showing this screen may;
  - **sign-in failed**: the login callback came back with `auth_error=<code>`. The gate says what
    happened in its own words and offers "Try again". Only the code is read, and only a code it
    knows; anything else reads as `failed`. It removes the marker from the address, so a reload
    does not say it again;
  - **the loop guard**: the gate sent this tab to sign in less than a minute ago and it is still
    signed out (a cookie that did not stick, in a frame or a strict browser). It stops and shows
    the sign-in screen with a button.
- **`mode="landing"`** shows the sign-in screen instead of redirecting, for an app with a public face.
- **`layout="card"`** (the default) is one centred card on a backdrop tinted with the brand colour;
  **`layout="split"`** puts the screen beside a picture (`slot="hero"`, with an optional `caption`),
  or the brand colour's gradient without one. Narrow screens drop the picture. Both are drawn from
  Web Awesome's tokens alone, so they follow the theme, light and dark.
- Attributes: `heading` (default: the page's title), `tagline`, `eyebrow` (split only),
  `session-url`, `login-url`, `logout-url`, `access-url`. The `session` property draws a session the
  host already read (`null` is signed out) and fetches nothing.
- Slots: the default (the app), `logo`, `heading`, `tagline`, `hero`, `caption`, `actions` (the
  sign-in screen's button) and `footer`.
- The host reflects `phase`: `loading`, `signed-out`, `no-access` or `signed-in`.
- `sub-sign-in` is sent before the redirect, cancelable, with the address in `detail.href`: an app
  that signs in another way calls `preventDefault()`.
- **Words** are `labels`, a partial `AuthGateLabels`; `registerAuthGateLabels('sv', {…})`
  registers them for a language.

`demos/todo` is the first app on it.

## `<sub-avatar>`

<ElementDemo name="avatar" />

The same identity without the menu: the picture, or initials (by grapheme, so `María José
García` is MG) on a colour that follows the principal. `show="name"` or `show="email"` puts the
text beside it. It reads the same session as the menu, or draws the `session` property.

## `<sub-date-input>`

A date, a date and time, or a range of dates, typed or picked from a calendar popover. It is what
the free core of Web Awesome lacks, since its date picker is Pro: the popup is `wa-popup`, the
calendar is drawn here, and it follows the page's theme and language.

```html
<sub-date-input name="due" label="Due" min="2026-01-01"></sub-date-input>
<sub-date-input type="datetime" name="starts" label="Starts"></sub-date-input>
<sub-date-input type="range" name="stay" label="Stay"></sub-date-input>
```

- **Values.** `date` is `2026-03-04`, a calendar date with no zone. `datetime` is the wall clock,
  `2026-03-04T14:30`, or an instant (`2026-03-04T13:30:00Z`, read in the browser's zone); the
  element's `instant` and the event's `instant` are the UTC instant an API takes, and that is what a
  form submits. `range` is the ISO interval `2026-03-01/2026-03-07`, and it fires `sub-change`
  `{ value, start, end }` once both ends are picked.
- **Typing.** The field reads a date in the page's language (`3/4/2026` is 4 March in `en-US`, 3
  April in `en-GB`) and always as ISO, when the person leaves it or presses Enter, and the form sees it
  as it is typed. What is not a date stays as typed, marked, and **submits nothing** (`badInput`) until
  it is fixed or the value is set some other way; a range with only its start submits nothing either.
  A date typed into a datetime keeps its time.
- **Clocks.** A datetime given as an instant is submitted as exactly that instant (seconds and a
  repeated hour's second occurrence included). A wall time the person chose is read in the browser's
  zone: the earlier of a repeated hour's two times, and a time in the hour a clock skips is refused
  ("That time does not exist here"), not moved. `min` and `max` compare the day only.
- **A form control.** It submits `name=value`, takes part in `required`, `min` and `max`
  (`YYYY-MM-DD`) validation, and resets and restores with the form. Days outside `min` and `max`
  are not offered.
- **Keyboard and screen readers.** The ARIA date-picker dialog: the calendar button has
  `aria-haspopup="dialog"`, opening focuses a day in a `grid`, and ↓ in the field opens it. Arrows
  move by a day or a week, Home and End to the week's ends, PageUp and PageDown by a month (Shift: a
  year), Enter or Space picks, Escape closes and returns to the field. A range's first pick is
  announced and the second ends it. A datetime's pick keeps the time and moves focus to it.
- **Language.** `lang` decides the date order, month and weekday names and the week's first day
  (`week-start` overrides it). Words are `labels`, resolved by `lang` like the table's
  (`registerDateInputLabels('sv', {…})`).

`/date-input-model` holds the calendar arithmetic, the typed-date reading and the range rules with no
DOM (`parseDate`, `formatDate`, `monthGrid`, `pickInRange`, `instantOf`, …).

## `<sub-reference-picker>`

A searchable combobox for a reference field: a task's list, an order's customer. It reads the same
`source` a table does, asks for rows as the person types, pages on scroll, and shows the referenced
row's label rather than its id. It stands in for a `wa-select` with every row loaded, which is fine
for ten rows and breaks past a few hundred, and it is the generic combobox for any list of rows.

```html
<sub-reference-picker name="customer" label="Customer" required></sub-reference-picker>
```

```ts
picker.source = {
  read: (query) => client.listCustomers({ q: query.q, limit: query.limit }),
  follow: (next) => client.follow(next),
  search: (q) => client.searchCustomers(q), // optional; read is used with `q` without it
  get: (id) => client.getCustomer(id).catch(() => null), // the label of a value not yet loaded
};
picker.labelOf = (customer) => customer.name;
picker.addEventListener('sub-change', (e) => save(e.detail.value));
```

- **Reads.** An empty term, or one shorter than `min-search` (2), browses the first page of `read`.
  A longer one calls `search` when the source has it, `read` with `q` when not. A slow answer to an
  older term never replaces a newer one, and the rows stay on screen while the next ones arrive. A
  403 reads "You may not see these", not "Nothing to choose from".
- **The value** is the row's id (`value`, `''` for none). Set on a form for an existing row, it calls
  `get` for the label; with no `get` it shows the id.
- **A form control.** It submits `name=value` in a plain `<form>`, takes part in `required`
  validation (`checkValidity()`, `reportValidity()`), and resets and restores with the form.
  `sub-change` `{ value, row }` fires when the person chooses or clears, then a plain `change`.
- **Keyboard and screen readers.** The ARIA combobox with a list popup: focus stays in the text
  field and the highlighted option is `aria-activedescendant`. ↓ and ↑ open the list and move the
  highlight (↓ on the last row asks for the next page), Enter chooses without submitting the form (only a row
  of the answer to what is typed: while a new term waits out its debounce or its read the rows shown are
  the previous term's, and Enter does nothing until they are replaced; a click chooses the row clicked),
  Escape closes the list and leaves a dialog around it open, Tab closes without choosing. A polite
  live region says "Loading…", "3 results" or "No matches".
- **Words** are `labels` (`ReferencePickerLabels`), resolved by `lang` as the table's are
  (`registerReferencePickerLabels('sv', {…})`).

`ReferencePickerModel` (`/reference-picker-model`) holds the reads and the highlight with no DOM.

## `<sub-entity-form>`

A form for one entity, built from a list of fields. It draws the control for each kind, checks what
it can before sending, shows the server's refusals on the fields they name, and handles "someone else
saved first". Every generated CRUD screen otherwise hand-rolls the same labels, errors,
disabled-while-saving and conflict handling, a little differently each time.

```html
<sub-entity-form submit-label="Add"></sub-entity-form>
```

```ts
form.fields = [
  { key: 'name', label: 'Name', required: true },
  { key: 'estimate', label: 'Estimate (h)', kind: 'number', nullable: true },
  { key: 'status', label: 'Status', kind: 'choice', options: [{ value: 'open', label: 'Open' }] },
  { key: 'list', label: 'List', kind: 'reference', required: true, source: lists },
];
form.values = task; // an edit; leave it unset to create
form.save = (payload) => client.updateTask({ id: task.id, ...payload });
form.load = () => client.getTask({ id: task.id }); // the latest, after a 412
form.addEventListener('sub-saved', (e) => close(e.detail.values));
```

- **Kinds.** `text` (default), `longtext`, `number`, `money`, `boolean`, `choice`, `date`, `datetime`
  and `reference`. Money stays a decimal string; a number is sent as a number.
- **What it sends.** A create sends every field, and empties the form for the next one. An edit
  (`values` set) sends only the fields that changed, so it never overwrites what the person did not
  touch, and an edit that changed nothing makes no write. A cleared `nullable` field is `null`. On a create, any other
  empty field that is not text is left out; on an edit it is refused ("This cannot be left empty"), because
  leaving it out would say saved over a value the server still holds.
- **A refreshed property.** `save`, `load` and `fields` of the same shape (same keys and kinds) can be new
  functions or arrays on every render: `save` and `load` are read when called, and nothing is rebuilt. New
  `values` for the same row (same `id`) is taken in like a reload after a conflict: boxes the person has not
  touched show it, touched ones stay, and one the other change also moved is marked. A different `id`, or
  fields of another shape, starts the form over.
- **Refusals.** An empty `required` field, a number that is not one and money that is not a decimal are
  refused before `save` is called. A thrown error with `status: 400` or `422` and `errors` (or
  `body.errors`) as `[{ path, message }]` puts each message on the field its path starts with, and the
  rest above the button; a generated client's `ApiError` is one. A 403 reads "You may not do this", not
  a failure.
- **A conflict.** A 412 stops the form and says the row changed. "Bring in the latest, keep my edits"
  calls `load`, takes the latest for every field the person did not touch, keeps their own, and marks a
  field the other save also changed; "Discard my edits" takes the latest whole. The form never touches
  `If-Match`: a generated client remembers the ETag it read and sends it on the next write.
- **Accessibility.** A message is put in the control's own hint slot, which Web Awesome describes its inner
  input by, so a person who tabs to a field hears it; a refused submit moves focus to the first field in
  error. A `readOnly` field is `readonly`, not disabled, on text boxes. A number is anything `Number()` accepts
  as finite (`0x10` passes), and money is `12.50`, not `12,50`.
- **Words** are `labels` (`EntityFormLabels`), resolved by `lang` (`registerEntityFormLabels('sv', {…})`).

`EntityFormModel` (`/entity-form-model`) holds the draft, the payload and the conflict round trip with no DOM.

## `<sub-entity-table>`

<ElementDemo name="entity-table" />

The rows of one paged read: its views, its sort, its filters and search, a selection, and the
actions a row allows. Sorting, filtering and paging all happen on the server. The table owns a
query and hands it to your read, so it never sorts or filters the rows it happens to have loaded.

```ts
table.source = {
  read: ({ sort, order, limit, view }) =>
    api.myLists({ ...(sort ? { sort } : {}), order, ...(limit ? { limit } : {}), ...(view === 'archived' ? { view } : {}) }),
  follow: (next) => api.follow(next),
  search: (q) => api.searchLists({ q }), // optional: the entity's search read, ranked and capped
  searchViews: ['active'], // optional: the index leaves archived rows out, so search them nowhere
};
table.filters = [{ key: 'status', label: 'Status', options: [{ value: 'open', label: 'Open' }] }];
table.columns = [
  { key: 'name', label: 'List', sort: 'name', href: (l) => `#/list/${l.id}` },
  { key: 'created_at', label: 'Created', kind: 'relative', sort: 'created_at', priority: 2 },
];
table.views = [{ id: 'active', label: 'Active' }, { id: 'archived', label: 'Archived' }];
table.actions = [{ id: 'archive', label: 'Archive', views: ['active'], bulk: true, run: (l) => api.archiveList({ listId: l.id }) }];
```

- **Sort.** A column with `sort` gets a header button that cycles through ascending, descending
  and the read's own order. The generated client types `sort` as the columns the model declares
  `sortable`, so a column that has no index behind it won't compile.
- **Paging.** By default the footer shows "21–40 of 132", a rows-per-page picker (`page-size`,
  default 25; the `pageSizes` property holds the choices) and Previous / Next. The page size
  reaches your read as the query's `limit`. Next follows the `next` link the server handed out;
  Previous re-reads the page through the link that led to it, so the walk stays a keyset walk.
  There are no page numbers, because a keyset walk can't jump to page 7, and faking it would mean
  an offset that drops and repeats rows while someone writes. "of 132" needs
  `paged: { total: true }`, which counts the whole filtered list on every page: see
  [what a total costs](/concepts/model#paged-reads). `paging="more"` swaps the pager for a single
  "Load more" that appends.
- **Search** (`source.search`) replaces the page with a ranked result, and the footer says so when
  the read was capped. A term shorter than two characters reads nothing. `searchViews` lists the
  views the search covers; in any other view there's no search box. While a search is showing,
  the filters are disabled, because a ranked search isn't filtered.
- **Filters** (`filters`: `{ key, label, options }`) are equality filters on the read's declared
  `filterable` fields. Each one shows its name beside its value ("Status Open"), and its value
  reaches your read as `query.filters[key]`. When a search or a filter returns nothing, the table says "Nothing matches"
  and offers Clear. That's a different message from "Nothing here".
- **Selection.** `selectable` adds checkboxes. Actions marked `bulk` run once per selected row,
  then the table reads once and reports what didn't happen ("2 of 3 done; 1 not allowed").
- **Refusals.** A 403 on the read shows a wall, never an empty list. A refused action keeps the
  rows on screen. A 409 or 404 on an action reads the view again.
- **Cells.** `kind` draws the value: `text`, `number`, `money` (a decimal string, never a float),
  `date`, `datetime`, `relative`, `badge` (with `tones`), `boolean` or `code`. `render(row)` returns a
  Lit template. `mount(cell, row)` hands you a light-DOM element for React, Vue or plain DOM, and
  your page's CSS applies inside it. It can return `{ update, unmount }`.
- **Column width.** `width` takes a CSS width, for a column narrower than its share of the row.
- **Words.** Everything the table shows or announces, its `aria-*` and `title` text included, can
  be replaced with `labels`, a partial `EntityTableLabels` (a function where the words carry a
  value; `ENTITY_TABLE_LABELS` holds the English). Each word resolves as: the table's own
  `labels`, then the words registered for its language, then English. `empty`, `forbidden-text`
  and `search-label` still work, and win over `labels` when set. The language is the nearest
  `lang` up from the table, then the page's; it also formats numbers, money and dates, and the
  table hands it to the Web Awesome components inside it. Six words are Web Awesome's own
  (`columns`, `rowsPerPage`, `search`, `loading`, `resetColumns`, and `columnMoved`, which is its
  `columnMovedToPosition`), so its translation file covers them:

  ```ts
  import '@awesome.me/webawesome/dist/translations/sv.js';
  import { registerEntityTableLabels } from '@substrat-run/elements/entity-table';

  registerEntityTableLabels('sv', {
    clear: 'Rensa',
    selected: (n) => `${n} valda`,
    range: (from, to, total) => `${from}–${to}${total === null ? '' : ` av ${total}`}`,
    // …
  });
  // <html lang="sv">
  ```
- **Row click.** `row-click` makes a whole row clickable: a click anywhere but a control in the row
  fires `sub-row-click` with `{ row }`. It's a pointer shortcut, so what it opens should also be
  reachable through a link or a button in the row.
- **Row detail.** `detail(cell, row)` draws below a row, across the whole table, the way `mount`
  draws a cell. `expanded` is the key of the open row, or null. The table never opens one itself,
  so a screen keeps that state and decides what opens it.
- **Selection the screen owns (opt-in).** `selection` is the selected row keys, and a screen can
  read or set it at any time. `sub-selection-change` fires with `{ keys, rows, parents }` when the
  person or a re-read changes it, not when the screen set it. `row-select` makes the row itself
  select: a click selects that row alone, cmd/ctrl-click toggles it, shift-click extends from
  the last anchor, cmd/ctrl+A selects the rows loaded now, and Escape clears. Rows that load
  after a cmd/ctrl+A are not added to it.
- **What happens to a selection (opt-in).** Under `row-select`, or once a screen sets
  `selection`, a selection survives a page turn and a shift-click ranges over the pages walked so
  far. A row a re-read no longer returns leaves it. A new sort, filter, search or page size keeps
  only the selected rows its first read still has, and a new view clears it. A `selectable` table
  with neither keeps its original rule: the selection is the rows on screen.
- **Opening a row (opt-in).** `row-open` fires `sub-row-open` with `{ row }` on a double-click or
  Enter. With `row-click` as well, `sub-row-click` waits `doubleClickMs` (300) and does not fire
  for a double-click, so a single click can preview and a double-click can open. A double-click
  slower than that window reports both.
- **Keyboard (opt-in).** Any of `row-select`, `row-open`, `row-draggable` or `childrenOf` makes the
  table an ARIA grid with one focusable row. Up and Down move, Home and End jump, Shift+Up and
  Shift+Down extend the selection, and Space toggles it. Controls inside a row stay in the Tab order.
  Tab lands on the row the cursor last stood on, or else on the first selected row. Rows are numbered
  across the whole list, so a screen reader names the right row after "Load more" or on a later page.
- **Following the cursor (opt-in).** `sub-cursor-move` fires with `{ key, row }` whenever a key moves
  the cursor onto a row. With `row-select`, `select-follows-cursor` also makes that row the selection,
  as in a file manager. Shift extends the selection as before, and Ctrl or Cmd moves without selecting.
- **Loading on scroll (opt-in).** `paging="scroll"` loads the next page as the end of the list comes
  into view, with no total needed. It keeps a real "Load more" for a keyboard or screen reader, and
  Down on the last row loads too. A re-read keeps every page already loaded.
- **Row action icons.** A `RowAction` takes `icon`, a Web Awesome icon name or `{ src }` for your own
  SVG, drawn with `label` as its accessible name and tooltip. **Use `{ src }`**: a name is fetched by the
  visitor's browser from Font Awesome's server when the page runs, and `{ src }` calls nobody. `menu: true`
  puts it in the "More" menu at the end of the row. Once any action says so, the others all stay on the row.
- **Right-click.** `sub-row-contextmenu` fires with `{ row, x, y, originalEvent }`. Call
  `preventDefault()` on it to keep the browser's own menu away and draw yours. Under `row-select`, a
  right-click on an unselected row selects it first.
- **A built-in row menu (opt-in).** `context-menu` draws a menu of the row's actions at a right-click, at
  the Menu key or Shift+F10 (at the row), and on a long touch press of a row that cannot be dragged. It is
  the actions you already declared, not a second list: a row under a selection of several offers the bulk
  actions, and an action's `menu: true` makes no difference. The app's own `sub-row-contextmenu` handler
  runs first and `preventDefault()` keeps the menu for the screen. The browser's own menu stays on a link,
  an input or an editable field, over selected text, with Shift held, and when the row has no action to
  offer. Every action is also reachable without the gesture, by the row's buttons and "More". Arrows, Home
  and End move, Enter or Space picks, Escape closes and the focus returns to the row. The menu closes by itself when a read drops its row or, for a menu of bulk actions, when the selection changes; the focus then goes to the row now at that place, or to the table.
  An action with `tone: 'danger'` asks "Label: row?" first, with Cancel focused. The row's own buttons and "More" do not ask by
  default, so an app that already asks inside its `run()` asks twice when the action is picked from the menu.
  `RowAction.confirm` makes it one rule: `true` asks on every route (the row's buttons, "More", the bulk bar and the menu),
  `false` on none, and absent keeps the default above. A bulk action asks once, with the count ("Label: 3 selected?").
  `RowAction.allowed(row)` narrows what is offered per row. It is **synchronous only** and has to return
  exactly `true`: a throw, a promise, or anything else leaves the action out, and the menu opens regardless.
  It runs on every render for every row, so keep it cheap and free of I/O; the buttons and the menu use the same
  answer. An action the host refused with a 403 is left out until the next read. The
  menu is a separate file the table loads on first use (`/row-menu`, 5.4 KiB minified, 2.0 KiB gzipped); the
  table's own part of it, in the root, is 6.9 KiB minified (2.7 KiB gzipped), so the root is now
  600.0 KiB minified (147.2 KiB gzipped). A board's cards open the same menu: see [`<sub-kanban>`](#sub-kanban).
  Its words are `registerRowMenuLabels`.
- **Drag and drop (opt-in).** `row-draggable`, narrowed by `canDrag(row)`, makes rows draggable.
  `sub-row-dragstart` carries `{ row, rows, dataTransfer, originalEvent }`, where `rows` is the whole
  selection if the row is part of it. Set `dataTransfer` on it, or call `preventDefault()` to refuse.
  `canDrop(row, dragged)` says which rows take a drop. Without it no row does, and a dragged row
  never takes itself. It runs on every pointer move, so keep it cheap. A hovered target has the
  `drop-target` part, and `sub-row-drop` fires with `{ target, dragged, dataTransfer, originalEvent }`.
  The preview says how many are moving; `dragLabel(rows)` words it. On touch a long press
  (`longPressMs`, 500) starts the drag with `dataTransfer` null, and a finger that moves first scrolls.
  What a drop means is up to the screen.
- **Nested rows (opt-in).** `childrenOf(row)` returns a read in the same shape as `source`, made
  with the table's query when the row first opens, so each level sorts on its own. `canExpand(row)`
  says which rows can open, and `rowRank(row)` keeps some first within a level (lower first, such as
  folders before files). `open` is the open row keys, and `sub-row-toggle` fires with
  `{ row, key, open, keys }`. Right opens a row or moves to its first child; Left closes it or moves
  to its parent. Row keys must be unique across every level. Use `paging="scroll"` for the top
  level. Each open row gets its own "Load more" line. A search is a flat list of matches, with no
  levels. `reload()` reads every open level again, and `reload(key)` reads one. A failed or refused
  child read shows inside its row. Selecting a parent does not select its children: the selection is
  exactly what was picked, `parents` on the event says what is under what, and `topmost: true` on a
  bulk action skips a row whose parent is selected too.
- **Narrow screens.** Columns with `priority` 3, then 2, are dropped while the table is wider than
  its frame.
- **Styling** goes from the outside in. First the theme's `--wa-*` tokens. Then `--sub-table-*`:
  `row-height`, `cell-padding-inline`, `cell-padding-block`, `header-background`, `row-hover`,
  `row-selected`, `indent` (one level of nesting) and `max-height` (setting a max height makes the header stick). Then
  `density="compact"`. Last, `::part()`: `frame`, `toolbar`, `bulk-bar`, `table`, `header-cell`,
  `row` (plus `selected` and `drop-target`), `cell`, `detail`, `footer` and `empty`.
- The `empty` slot replaces the empty text, for example with a "Create" button.
- **Events.** `sub-query-change` fires with `{ query }` whenever the person changes the view,
  sort, filters or search, so a screen can keep the query in its URL and hand it back through the
  `query` property. `sub-action-done` fires with `{ action, rows }` after an action succeeds.
- **Choosing columns (opt-in).** `column-picker` adds a Columns button to the toolbar: a
  checkbox per column to show or hide it, and a drag handle plus Move up / Move down buttons to
  reorder it, so a keyboard or a screen reader can do anything a drag can. Reset columns
  goes back to the declared columns. The first column names the row and is always shown. The
  choice is a `layout` (`{ order, hidden }` by column key), kept apart from the query because it
  changes nothing the server is asked. `layout-key` keeps it in this browser. A screen that
  would rather keep it on the account listens for `sub-layout-change` and hands it back through
  `layout`. A column the table drops for lack of room is listed as "Hidden while narrow", so
  it does not seem to have vanished. Without `column-picker` the columns are exactly the ones given.
- **The query in the URL.** The table never writes to the URL itself, because the page owns
  its routing and may show two tables. `queryToParams(query, spec)` and
  `queryFromParams(params, spec)` give every app the same parameters
  (`?view=archived&sort=name&order=desc&done=1&q=milk`). `spec` lists the views, sorts, filter
  values and page sizes a link may name, and anything else is dropped, so a stale link shows
  the defaults instead of a refused read. Values equal to `spec.defaults` are left out, and
  `prefix` keeps two tables apart. The page itself is not written: a cursor answers one query
  at one moment, so a link or a reload starts at the first page. `demos/todo/app/src/elements.tsx`
  wires it with `replaceState`, so Back leaves the screen instead of stepping through filters.

`EntityTableModel` is everything here except the drawing, with no DOM in it.

## `<sub-entity-detail>`

One record's read view: its fields as label/value pairs, the lists of child entities that belong to it
(each an embedded [`<sub-entity-table>`](#sub-entity-table)), and the actions that can be taken on it.
It is the table's other half and shares its parts: the same field kinds, the same formatting
(`cellText`), the same cell markup and the table's own `RowAction`, so a value reads the same in a
row and on its record and an action is declared once.

Import `@substrat-run/elements/entity-detail`. It is not part of the package root: it adds about
11 KiB minified (2.9 KiB gzipped) to the root import, which cannot be tree-shaken.

```js
const detail = document.querySelector('sub-entity-detail');
detail.heading = 'Order 1042';
detail.fields = [
  { key: 'status', label: 'Status', kind: 'badge', tones: { open: 'success' } },
  { key: 'total', label: 'Total', kind: 'money', currency: 'SEK', group: 'Money' },
  { key: 'customer', label: 'Customer', href: (order) => `#/customers/${order.customerId}` },
];
detail.load = () => api.orders.get('1042'); // a refusal is a thrown error with `status`
detail.actions = [{ id: 'close', label: 'Close', run: (order) => api.orders.close(order.id) }];
detail.related = [{ id: 'lines', label: 'Lines', columns: lineColumns, source: (order) => api.orders.lines(order.id) }];
```

- `fields` take the table's `kind`s (`text`, `number`, `money`, `date`, `datetime`, `relative`, `badge`,
  `boolean`, `code`) and `value`, `tones`, `currency`; `group` lists fields under a heading. A field's
  `href` makes the value a link, and only a hash, a path, or a web, mail or phone address is drawn as one:
  `javascript:`, `data:` and the like render as plain text. A table cell's `href` follows the same rule.
- `load` is the read, called again after an action and by `reload()`; `record` shows one already read.
- **States.** Still loading, not found (404), not allowed (403) and failed (anything else, with the
  server's message and *Try again*) are four different things on screen. A failed re-read over a record
  leaves the record and says so above it.
- `actions` are the table's `RowAction`s, with `menu` and `icon` and `tone` meaning what they mean on a
  row. A 403 says the person may not do it, a 409 or 404 reads the record again before saying it went
  stale, and a deleted record then shows as not found. `sub-action-done` `{ action, record }` follows
  one that ran.
- `related` lists are `{ id, label, source(record), columns, actions?, when? }`; a list with `when`
  returning false is left out.
- **Words.** `labels` (a partial `EntityDetailLabels`) or `registerEntityDetailLabels('sv', {…})`.
- `EntityDetailModel`, `detailPairs`, `groupPairs` and `relatedFor` (`/entity-detail-model`) are its
  logic with no DOM.

## `<sub-filter-bar>`

The views, equality filters and search box of a read, bound to a `TableQuery`. It is the table's own
toolbar taken out, so a screen can put it beside a table, a board or anything else that reads with a
query, and the table has no second copy of it: `<sub-entity-table>` draws this element, and looks and
behaves as it did.

Import `@substrat-run/elements/filter-bar`. It is not exported from the package root, but the table
imports it, so a root import carries it regardless: moving the table's controls into it added 4.9 KiB
minified (0.9 KiB gzipped) to the root, and a table's own entry grew by the same.

```js
const bar = document.querySelector('sub-filter-bar');
bar.views = [{ id: 'open', label: 'Open' }, { id: 'all', label: 'All' }];
bar.filters = [{ key: 'status', label: 'Status', options: [{ value: 'a', label: 'Active' }] }];
bar.searchable = true;
bar.query = query; // the screen's TableQuery
bar.addEventListener('sub-filter-change', (e) => {
  query = e.detail.query; // the next query: apply it, and hand it back
  bar.query = table.query = query;
});
```

- **Who owns the state: whoever holds the query.** The bar keeps none. It draws the `query` it is given,
  and a change is `sub-filter-change` `{ query, change }`, carrying the *next* query for the owner to
  apply (`change` is `{ kind: 'view' | 'filter' | 'search' | 'clear', … }`; the event neither bubbles nor is composed, so listen on the bar itself). Giving the owner's value
  back is the whole contract, so a bar and a table bound to one query cannot fight: there is one value,
  and an echo of it changes nothing. A table inside a screen takes the same `query` property after its
  first read and applies only what differs. The one thing the bar holds is a term still being typed,
  sent after `debounce` (250 ms) and dropped if the term in the query changes under it. The owner handing back the term just sent is not a change, so an owner that answers later (a store, the URL) loses nothing typed in between.
- Inside `<sub-entity-table>` the table is the owner: its toolbar is this bar over its model's query,
  and the bar's event stays inside the table. A screen hears the table's own `sub-query-change`.
- `views` (a switch from two up), `filters` (a select each) and `searchable` (the read has a search;
  `searchViews` when only some views are covered). A term of `min-search` (2) letters in a searchable view
  is a search, and the filters pause while it is on, since a search is ranked, not filtered; `searching`
  overrides that when the owner knows better.
- **Words.** `labels` (a partial `FilterBarLabels`: `view`, `search`, `anyValue`, `searchNotFiltered`) or
  `registerFilterBarLabels('sv', {…})`; the search word is Web Awesome's.
- `FilterBarModel`, `filtersWith`, `searchableIn` and `searchingIn` (`/filter-bar-model`) are its logic
  with no DOM, and the table's model uses the same ones.

## `<sub-attachments>`

One record's files: the list, an upload, a preview for the kinds that are safe to preview, and a
remove. The platform ships a door for reading and deleting a file and an upload link for putting one
in, and no list route and no upload route of its own; the app's list route and mint operation are the
app's code. So the element takes four functions and draws what they answer.

Import `@substrat-run/elements/attachments`. It is not exported from the package root and nothing in
the root imports it: the root stays at 593.1 KiB minified (144.5 KiB gzipped), and the element alone
is 201.4 KiB minified (49.1 KiB gzipped), Web Awesome's button, callout and skeleton included.

```js
const files = document.querySelector('sub-attachments');
files.heading = 'Files';
files.canWrite = me.can('contract:write'); // hides the control, see below
files.canRemove = me.can('contract:write');
files.source = {
  list: () => api.get(`/api/contracts/${id}/files`), // [{ id, filename, contentType, size, sha256 }]
  mintUpload: (file) => api.post('/api/contracts/upload-link', { contractId: id, filename: file.name }), // { url }
  // remove and openUrl are optional: absent, a file opens at, and is removed through,
  // `/api/attachments/:id` (`base`), which an app opts into with `attachments: true`.
};
files.addEventListener('sub-attachment-uploaded', (e) => toast(`${e.detail.name} uploaded`));
```

The two app-side halves, in the app:

```ts
// A list route: the file records, read as the signed-in person.
app.get('/api/contracts/:id/files', async (c) => {
  const files = await (await door.attachments(c)).list({ entityType: 'contract', entityId: c.req.param('id') });
  return c.json(files.map(({ id, filename, contentType, size, sha256 }) => ({ id, filename, contentType, size, sha256 })));
});

// A mint operation. It checks its own key first; the target declares `uploadLinks`.
'contract/upload-link': async (ctx, input) => {
  assertAllowed(await ctx.check('contract:write', { entityType: 'contract', entityId: input.contractId }));
  const link = await ctx.attachments.mintUploadUrl({ entity: { entityType: 'contract', entityId: input.contractId }, filename: input.filename });
  return { url: `${PUBLIC_ORIGIN}${link.path}` };
},
```

- **Hiding a control is a courtesy; the server decides.** `can-write` and `can-remove` only keep a person
  from being offered what they would be refused. The read, the mint and the delete are each checked
  again on the server as the signed-in person, and a refusal is shown as such (a 403 on the list is a
  wall, not an empty list; a refused upload says so on that file).
- **An upload is one file, whole, to a link minted just before it.** The element asks `mintUpload` for
  each file right before sending it, then sends the file to the link with no credentials and no referrer,
  carrying an `Idempotency-Key`. A link that has expired (410) is minted once more; a second 410 says the
  upload could not be completed. A lost network keeps the same link and key for the retry, and before
  that retry the list is read: a record that was not there when the link was minted and whose `sha256` is
  the file's (hashed in the browser, only on this retry) is the one that was stored, and the file is not
  sent again. Name and size are not compared, since another person's file could share them. So the list's
  records should carry `sha256` (the door's upload answer has it). With no hash in the list, a list that
  cannot be read, or a hash that cannot be made, the retry goes ahead; what is still possible is a file
  stored twice, never one that is not stored. The link is
  a secret: it is not in the DOM, an attribute, an event, a log line or an error text, and it is never
  held longer than the one upload and its retry.
- **An upload is told to the app however it ends**: `sub-attachment-uploaded` `{ name, source }` and
  `sub-attachment-failed` `{ name, reason, source }`, never a link. Binding the element to another record
  does not stop files already added: they go on to the record they were added to, are no longer drawn, and
  these events still arrive, naming the `source` they were added under so the app can say which record a
  file was lost for.
- **Each way an upload ends has its own words**: too large (413), not an accepted kind (415), the link
  expired (410), not allowed (403), no connection, and a general failure. One failed file does not stop
  the others; each line can be retried (except too-large and not-accepted, which a retry would not change)
  or dismissed. `max-bytes` refuses a file over it before any link is minted.
- **After an upload or a remove the list is read again**, and an answer to an older read never
  overwrites a newer one. A remove that finds the file already gone (404) reads again and says it changed.
- **What is previewed.** Only a file whose *stored* content type is exactly one of a fixed list: PNG,
  JPEG, GIF, WebP and AVIF images, and common audio and video types. An unknown, empty or parameterised
  type is a name, size and download link; SVG, HTML and PDF are never previewed. The type is the stored
  record's, not the file name's. The server normalises it on the way in (the request's type, else the
  extension, else the bytes) and checks the bytes only for PDF, PNG, JPEG and GIF; any other type on the
  allowlist is stored as the uploader claimed it. That is why a preview is a plain `<img>`, `<audio>` or
  `<video>`, which run nothing, over a route that answers every file as an attachment with `nosniff` and a
  sandboxing content-security-policy. Images load lazily at a set size; audio and video load nothing until played.
- **File names are text.** A name is drawn as text and never as markup, and a link is drawn only for an
  address the shared link rule admits.
- **Words.** `labels` (a partial `AttachmentsLabels`) or `registerAttachmentsLabels('sv', {…})`.
- `AttachmentsModel`, `previewOf`, `formatBytes` (`/attachments-model`) are its logic with no DOM.

## `<sub-activity>`

What happened to one record: its timeline, newest first, a page at a time — what happened, when, and by
whom, with comments when the app keeps them. The platform has no route for a record's history; the kernel's `readTimeline` is read inside an
app's own operation, so the element takes that read as a function.

Import `@substrat-run/elements/activity`. It is not exported from the package root and nothing in the
root imports it: the root stays at 593.1 KiB minified (144.5 KiB gzipped), and the element alone is
195.0 KiB minified (47.2 KiB gzipped), Web Awesome's button, callout and skeleton included.

```js
const activity = document.querySelector('sub-activity');
activity.heading = 'Activity';
activity.types = { 'contract.signed': 'signed the contract', 'contract.renewed': 'renewed the contract' };
activity.source = {
  load: ({ cursor }) => api.get(`/api/contracts/${id}/activity`, { cursor }), // { entries, nextCursor }
};
```

An entry is `{ id, type, occurredAt, who?, comment? }`, and `who` is the words to show. The app's operation decides
it per caller, on the server: one check for the record, one more, once per call, for whether this
person may see who did what, and each entry mapped explicitly to those fields:

```ts
// The declared output has no actor. It documents the wire for the client and OpenAPI, and the handler
// returns THROUGH it: a plain `z.object` drops a key it does not declare, so an actor that slipped
// into an entry is removed by that parse. (`z.looseObject` keeps it, `z.strictObject` throws.) No host
// parses an output for you; this call is the protection, beside the explicit mapping.
const activityOutput = z.object({
  entries: z.array(z.object({ id: z.string(), type: z.string(), occurredAt: z.string(), who: z.string().nullable(), unreadable: z.boolean().optional() })),
  nextCursor: z.string().nullable(),
});
'contract/activity': {
  permission: 'contract:read',
  input: z.object({ contractId: z.string(), cursor: z.string().optional() }),
  output: activityOutput,
},
// Its handler, bound to that declaration. The operation decides per caller, on the server: one check for the record, one more (once per
// call) for whether this person may see who did what, and each entry mapped EXPLICITLY to the four
// fields the element draws. The mapping keeps the actor out, and the parse through the schema holds it.
// `readHistory`'s payload, authorization chain and impersonation are not for this element either:
// what a person may learn from them is a disclosure decision, made here.
'contract/activity': async (ctx, input) => {
  const record = { entityType: 'contract', entityId: input.contractId };
  assertAllowed(await ctx.check('contract:read', record));
  const mayNameActors = (await ctx.check('contract:read-actors', record)).allowed;
  const page = await readTimeline(ctx, record, input);
  return activityOutput.parse({
    entries: page.entries.map((e) => ({
      id: e.id,
      type: e.type,
      occurredAt: e.occurredAt,
      who: mayNameActors && e.decodeError === undefined ? displayNameOf(ctx, e.actor) : null, // the app's own helper; the words to show, or null
      unreadable: e.decodeError !== undefined,
    })),
    nextCursor: page.nextCursor,
  });
},
```

Leaving the actor out on the page is not enough: an id the browser was sent is told to anyone who
opens the network tab, and is a stable identifier that can be matched across records and routes. So the
element has no actor in its types, and the operation's declared output has none either. The declaration documents the wire, and the handler returns through it (`activityOutput.parse`), which drops a key it does not declare; no host parses an operation's output for you, so that call and the explicit mapping are the protection.

`readHistory` also returns each event's payload, its authorization chain and any impersonation. What a
person may learn from those is a disclosure decision, and this element does not draw them: the app
puts what it chooses into a type's label.

- **Who.** `who` is drawn as text. An entry without one reads "Someone". Anything else an entry
  carries is ignored: it never enters the element's state, the DOM or an event.
- **What.** `types` gives each event type its words. A type with none reads "made a change", never the
  raw type.
- **Erased and unreadable entries** (`erased: true`, `unreadable: true`) are told as that, with no `who`.
- **A 403 is a wall, not an empty list**; a failed read says so with a retry, and a failed later page keeps
  the rows. Earlier pages come with "Show earlier" by `nextCursor`; an answer to an older read never
  overwrites a newer one.
- **Comments** are the app's to store: the platform has no read or write for them. An entry with
  `comment` shows that text under who wrote it, as text, and a source with `comment(text)` gets a
  comment box. Leave it off for a person who may not comment; the write checks again.

  ```js
  activity.source = {
    load: ({ cursor }) => api.get(`/api/contracts/${id}/activity`, { cursor }),
    comment: (text) => api.post(`/api/contracts/${id}/comments`, { text }), // the new entry
  };
  ```

  `comment(text)` resolves to the entry `load` would now give, which goes on top; Ctrl+Enter or
  Cmd+Enter sends. Once it resolves the comment counts as saved, and an answer with no string `id` makes
  the element read again. A 403 says the person may not comment, any other failure that it could not be
  added, and the text stays in the box. A failed request does not prove that nothing was saved, since
  the answer can be lost on the way, so have the write tolerate the same comment sent twice. Keep the
  same `source` object while the record is the same: a new one starts over and empties the box, and
  `reload()` keeps the text. To page comments and events as one, have the write store the comment
  and emit an event on the record, and have `load` put the text on that event's entry (`readHistory`
  gives the payload that names it). Add `comment` to the declared output, or the parse drops it.
- **Words.** `labels` (a partial `ActivityLabels`) or `registerActivityLabels('sv', {…})`.
- `ActivityModel` (`/activity-model`) is its logic with no DOM.

## `<sub-chart>` and `<sub-stat-tile>`

A bar or line chart of one or more series, a donut of one, and a tile for one number with how it moved.
All are drawn here, with no charting library: `<sub-chart>` is SVG, and the number is always also a table.

Import `@substrat-run/elements/chart` and `@substrat-run/elements/stat-tile`. Neither is exported from the
package root, which stays at 593.1 KiB minified (144.5 KiB gzipped). The chart alone is 203.1 KiB minified
(49.7 KiB gzipped) and the tile 186.4 KiB (45.0 KiB gzipped), Web Awesome's button, callout and skeleton
included; the chart's own logic, `/chart-model`, is 7.2 KiB (2.9 KiB gzipped).

**The platform has no read that aggregates.** There is no model-declared group-by or sum a page can call:
a paged list carries a count (`X-Total-Count`) and nothing more. The app computes the series in its own
operation, behind its own permission check, over its own tables with `ctx.sql`, and the element takes that
read as a function:

```ts
// An app's operation: the check first, then the aggregate.
'order/by-month': async (ctx, input) => {
  assertAllowed(await ctx.check('order:read'));
  const rows = ctx.sql.query<{ month: string; total: string }>(`SELECT month, total FROM order_totals ORDER BY month`);
  return { series: [{ label: 'Revenue', points: rows.map((r) => ({ x: r.month, value: r.total })) }] };
},
```

```js
const chart = document.querySelector('sub-chart');
chart.heading = 'Revenue by month';
chart.kind = 'bar'; // or 'line', or 'donut'
chart.format = 'money'; chart.currency = 'USD';
chart.source = { load: () => api.post('/api/orders/by-month', {}) }; // { series: [{ label, points: [{ x, value }] }] }

const tile = document.querySelector('sub-stat-tile');
Object.assign(tile, { label: 'Open tickets', value: '42', delta: '8', good: 'down', deltaLabel: 'since last week' });
// or: tile.source = { load: () => api.post('/api/tickets/open', {}) }   // { value, delta? }
```

- **The same numbers without seeing the chart.** The chart is an image with a text alternative, followed
  by a real table of every point; "Show as table" shows it to everyone. A tile is plain text, number first.
- **Numbers are strings.** Values are decimal strings (money included) and are printed from the string through
  `Intl.NumberFormat`, never from a float, with every digit the string has (`0.0004` is `0.0004`, not `0`;
  money keeps at least its currency's digits). An exponent form (`1e-7`, or a number whose `String` has one) is
  expanded to a plain decimal from its digits. `Number()` is used only to put a value at a position on the page,
  so a drawing is approximate and the number shown is exact. A value that is not a decimal is a gap, drawn as
  none and printed "—".
- **Colour is never the only difference.** Series take the theme's brand and neutral tokens, so light, dark
  and forced colours follow the theme (`--sub-series-1` … `--sub-series-6` override them), each at 4:1 or
  more against the surface in light and dark. Success, warning and danger are not used for series, since they
  mean something elsewhere. Each series also has its own dash (lines) or pattern (bars: solid, two diagonals,
  horizontal, dots, grid), its own mark, and a legend entry; no two of the six share one.
- **The order of the categories.** `categories` in the data, when the source gives it, is the order, left to
  right and top to bottom in the table; categories its points name that it left out follow. Without it, ISO dates
  and times (`2026-01`, `2026-01-31`) are sorted ascending, so series that start at different times do not
  zig-zag, and anything else keeps the order the series first name it.
- **Limits.** At most `max-series` (6, and never more than 6, since only six are told apart) series and `max-points` (60) categories are drawn. Past that the chart is
  not drawn, says how many there are, and the table has all of them; nothing is dropped silently.
- **A series that names a category twice is refused**, in words, and nothing is drawn: either value could be the one meant.
- **Edge cases.** No series, or none with a value, is "No data." and no axes. One point is a labelled bar or
  mark. Negative values hang below a zero baseline, and the axis always includes zero. A gap breaks a line, and a point alone between gaps (or at the end of one) always gets its mark, however many categories there are.
- **A tile's trend** is an arrow and a word, never colour alone. Up is not always good, so with no `good`
  (`up` or `down`) it only says "up" or "down" in a neutral colour; with it, it also says "better" or
  "worse", and only then is it coloured.
- **A failed or 403 load is a wall, not "No data."** A failed re-read keeps the earlier data, in the chart and in the tile, and says it is the earlier number.
- **A donut** is one series as parts of a total: each category is a slice, clockwise from the top, with its
  pattern, name and value in the legend. It prints only the numbers the app gave, so no total and no
  percentage. More than one series, a value below zero, all zeros or more than six categories are not drawn:
  it says why, and the table has the numbers. A gap or a zero has no slice and stays in the legend.
- **Words.** `labels` or `registerChartLabels('sv', {…})` and `registerStatTileLabels`.
- `chart-model` has the read, the limits, the layouts and the trend with no DOM.

## `<sub-kanban>`

<ElementDemo name="kanban" />

Cards in columns, where a column is a state and moving a card changes it. Hand it the columns
and the cards; the board shows them, and the moves made on it since.

```ts
import '@substrat-run/elements/kanban';

board.columns = [
  { key: 'todo', label: 'To do', colour: '#c4c4c4' },
  { key: 'doing', label: 'In progress', limit: 3, colour: '#fdab3d' },
  { key: 'review', label: 'Review', limit: 2, strict: true },
  { key: 'done', label: 'Done' },
];
board.cards = tickets; // each with `id` and `status`, or set `keyOf` / `columnOf`
board.canDrop = (ticket, from, to) => TRANSITIONS[from].includes(to);
board.move = (m) => api.moveTicket({ ticketId: m.key, status: m.to, after: m.after, before: m.before });
```

- **Drag.** The card lifts out tilted (`--sub-kanban-tilt`, 3deg) and sways a little with the
  pointer. A gap opens where it will land and the other cards slide aside. Near an edge the
  board and the column scroll. On touch, hold the card for a moment before dragging, so a
  swipe still scrolls. Escape puts the card back.
- **Rules.** A column `canDrop` refuses is dimmed while a card is held, and says so when the
  card is over it. A reorder within a column is never refused. `limit` shows "2 / 3" in the
  header, warning at the limit and over it; `strict` also refuses the card that would take the
  column over.
- **Keyboard.** Space picks a card up. Arrow keys move it, skipping columns that refuse it, and
  Home / End take it to the top or bottom. Space or Enter drops it, Escape cancels. When no card
  is held, arrow keys move focus between cards. A screen reader hears every step.
- **Saving.** `move(m)` is called after the board already shows the move. While it is pending
  the card is marked busy; if it rejects, the card goes back and `sub-move-failed` fires.
  `sub-card-move` fires first and can be cancelled. `after` / `before` name the card's new
  neighbours, for a rank between them.
- **Without a drag.** `moveTo(key, column, index?)` makes the same move from a "Move to…" menu
  or a command palette.
- **A card's menu.** Give the board `actions`, the same `RowAction[]` a table takes, and each card
  that may be offered one gets a "More actions" button. The same menu opens at a right-click, the
  context-menu key or Shift+F10. A long press stays the lift, so on a touch screen the button is the
  way in. `allowed`, `tone`, `confirm` and `icon` behave as in a table's menu; `views`, `bulk`, `menu`
  and `topmost` mean nothing on a board. `sub-action-done` `{ action, card }` says to re-read `cards`.
  A rejected action shows a note above the board and fires `sub-action-failed`
  `{ action, card, error }`, and one refused with a 403 is left out until the next `cards`. The menu
  is the table's separate file, loaded on first use; the board's own part adds 5.1 KiB minified
  (1.3 KiB gzipped) to the root import.

  ```ts
  board.actions = [
    { id: 'archive', label: 'Archive', run: (ticket) => api.archiveTicket({ ticketId: ticket.id }) },
  ];
  board.addEventListener('sub-action-done', async () => (board.cards = await api.listTickets()));
  ```
- **No order within a column.** When the screen cannot store an order inside a column (the
  columns are a derived value, or cards are ordered somewhere else), set `sortable="false"`. No
  gap opens in the card's own column, so dropping it there leaves it where it was. In another
  column the gap shows where it will actually land — among that column's cards by their place
  in `cards` — rather than following the pointer. Up, Down, Home and End on a held card say the
  column has no order; Left and Right still change column. `moveTo` ignores `index`, and a move's
  `index`, `after` and `before` describe where the card landed.
- **Colours and width.** A column's `colour` (any CSS colour) is drawn as a dot before its label
  and set on the column as `--sub-kanban-column-accent`, for a status whose label has a colour.
  Draw it another way through `::part(header)` (a bottom border, say), and hide the dot with
  `::part(accent)`. Columns start at `--sub-kanban-column-width` (18rem); set
  `--sub-kanban-column-grow: 1` and a few columns share out a wide board.
- **Words.** Everything the board shows or announces can be replaced with `labels`, a partial
  `KanbanLabels` (a function where the words carry a value, so plurals and word order work in
  any language; `KANBAN_LABELS` holds the English). Each word resolves as: the board's own
  `labels`, then the words registered for its language, then English. The language is the
  nearest `lang` up from the board, then the page's. The words are registered in Web Awesome's
  own translation registry, beside those of the Web Awesome components inside the board, and the
  board hands those components its language, so one `lang` switches both:

  ```ts
  import '@awesome.me/webawesome/dist/translations/sv.js';
  import { registerKanbanLabels } from '@substrat-run/elements/kanban';

  registerKanbanLabels('sv', {
    addCard: 'Lägg till kort',
    count: (n, limit) => `${n} kort${limit === undefined ? '' : `, gräns ${limit}`}`,
    moved: (card, column, position, total) => `Flyttade ${card} till ${column}, plats ${position} av ${total}.`,
    // …
  });
  // <html lang="sv">
  ```
- **Drawing cards.** `renderCard(card)` (Lit) or `mount(el, card)` (React, Vue), as a table
  cell does. A click or Enter on a card fires `sub-card-open`.
- **Adding cards.** `addable` puts "Add a card" under each column. It opens a field: Enter
  fires `sub-card-add` `{ column, title }` and keeps the field open for the next one, Escape
  closes it. The board makes no card itself — the screen creates it and hands it back in
  `cards`, as the demo above does in memory.
- **Setting `cards` again.** The board draws the new list in its order, with any move still
  saving laid over it, until its save settles. A move already saved is the list's to hold, so record it when `move` resolves, or re-read the
  list, before handing it back:

  ```ts
  board.move = async (m) => {
    await api.moveTicket({ ticketId: m.key, status: m.to, after: m.after, before: m.before });
    tickets = await api.listTickets(); // ordered by rank, the move included
  };
  ```
- `prefers-reduced-motion` turns off the tilt, the sliding and the settle.

## `<sub-assistant>`

<ElementDemo name="assistant" />

A conversation with an assistant: the transcript and the box to type in, and nothing around them.
It has no popup, modal or sidebar mode. It fills the box you give it, so give it a height, and put
it in whatever container the screen wants.

Your app creates the model and keeps it. Closing a dialog then keeps the conversation, and a new
model is a new conversation.

```ts
import '@substrat-run/elements/assistant';
import { AssistantModel } from '@substrat-run/elements/assistant-model';

const model = new AssistantModel({
  source: {
    async *send({ text, history }) {
      const { answer } = await api.ask({ messages: [...history, { role: 'user', text }] });
      yield { t: 'text-delta', pid: 'answer', delta: answer };
      yield { t: 'turn-finish', reason: 'done' };
    },
  },
});

document.querySelector('sub-assistant').model = model;
```

A source is one method that yields the events of `@substrat-run/contracts/assistant-stream`. A
plain request and response is the short generator above, and a streaming backend is another source
for the same model. If your source receives events over the wire, read them with
`readAssistantStreamEvent` so that a newer server cannot break an older page. Add `cancel()` to
offer a Stop button; without it, none is drawn.

**Where the answer comes from.** `api.ask` above is a route on your app's worker, and the
worker calls the model with the platform's model host,
[`createModelHost`](/reference/vertical-host),
which runs on platform-held credentials. Do not add a provider key to the app. Declare
`"usesModels": true` under `substrat` in its `package.json` so a push binds `env.AI`, and call
`models.run({ spec, attribution, system, messages })` from the route, outside any operation.
The route returns `run.text`, and the source yields it as the `text-delta` above.

| | |
|---|---|
| Properties | `model`; `labels`, a partial `AssistantLabels` over the English defaults |
| Attributes | `label` (the transcript's accessible name), `placeholder`, `max-length`, `heading-level`, `hide-composer` |
| Slot | `empty`, shown before the first question |
| Event | `sub-assistant-source`, with `{ citation, turn }`, when a source is clicked |
| Method | `focus()`: the input, or the transcript under `hide-composer` |

Answers are plain text, and the model's output is never treated as markup.

**Your own input.** Under `hide-composer` the element draws no box, and your input calls
`model.send(text)`. It returns `false` when there is nothing to send or an answer is still coming,
so you know to keep what was typed.

**Tool calls and notes.** Tool events are drawn as one quiet line, such as "Used list findings".
To say it in your own words, yield `{ t: 'host-event', kind: 'read', text: 'Read 3 customers' }`
instead. The same event records something your app did because of the answer, like "Updated the
canvas".

**Sources.** Yield `{ t: 'source', sid, title, ref }` and the element draws a button, and tells you
through `sub-assistant-source`; `ref` is your own handle on the record. With an `http(s)` `url` it
draws a link instead, and `preventDefault()` on the event keeps it from opening. Take `url` from
your server, never from the model's text.

Two optional fields make a source easier to place. `kind` says what sort of thing it is, and the
element draws an icon for `document`, `pdf`, `spreadsheet`, `presentation`, `image`, `email`,
`record` and `web` (`ASSISTANT_SOURCE_KINDS`); any other kind draws no icon, so a newer kind
never breaks an older page. `detail` is a short line drawn quietly after the title, for where the
thing lives when the title alone does not say:

```ts
yield { t: 'source', sid: 'f1', title: 'lease.pdf', ref: 'file/1', kind: 'pdf', detail: 'Family' };
```

**Words.** `labels` replaces any string the element says, including what a screen reader hears:

```ts
element.labels = { retry: 'Försök igen', working: 'Arbetar…' };
```

**Keys.** The element listens to nothing above itself. Enter on one of its own buttons is handled
there and marked with `preventDefault()`, so a command palette listening at `window` should start
with `if (event.defaultPrevented) return;`. Don't use Tab to switch a palette's modes once there is
a conversation, or keyboard users can't reach Retry or a source.

### Putting it somewhere

```html
<!-- A ⌘K modal. Your code binds the shortcut. -->
<wa-dialog label="Ask"><sub-assistant style="height: 28rem"></sub-assistant></wa-dialog>

<!-- A sidebar. `wa-split-panel` or `wa-page` docks it instead. -->
<wa-drawer label="Ask" placement="end"><sub-assistant style="height: 100%"></sub-assistant></wa-drawer>

<!-- A chat popup. Your code adds the launcher and any unread badge. -->
<div style="position: fixed; inset: auto 1rem 1rem auto; width: 24rem; height: 32rem">
  <sub-assistant style="height: 100%"></sub-assistant>
</div>
```

### Without Web Awesome

The element loads no Web Awesome component, only reads its tokens, and each token has a readable
fallback. An app on another stack maps its own colours and is done:

```css
sub-assistant {
  --wa-color-text-normal: hsl(var(--foreground));
  --wa-color-text-quiet: hsl(var(--muted-foreground));
  --wa-color-neutral-fill-quiet: hsl(var(--muted));
  --wa-color-surface-border: hsl(var(--border));
  --wa-color-surface-default: hsl(var(--background));
  --wa-form-control-border-color: hsl(var(--border));
  --wa-color-brand-fill-loud: hsl(var(--primary));
  --wa-color-brand-on-loud: hsl(var(--primary-foreground));
  --wa-color-brand-fill-quiet: hsl(var(--accent));
  --wa-color-brand-on-quiet: hsl(var(--primary));
  --wa-color-danger-on-quiet: hsl(var(--destructive));
  --wa-border-radius-m: var(--radius);
  --wa-font-family-body: inherit;
}
```

Beyond the tokens, `--sub-assistant-gap` sets the spacing and `::part()` reaches `transcript`,
`turn`, `question`, `ai-marker`, `answer`, `trace`, `working`, `sources`, `source`, `source-icon`,
`source-detail`, `provenance`, `note`, `failure`, `retry`, `jump`, `composer`, `input`, `send` and
`stop`.

## The session read

`sessionAt(url)` returns the one `SessionStore` per URL that every element on the page shares,
so the page reads `/api/me` once. It reads again when the tab comes back into view, and a refresh
that fails keeps the last answer: going offline does not look like signing out. Subscribe to it
for your own sign-in gate, so it and the header agree.

Its `state.phase` is `loading`, `signed-in` (with the `session`), `signed-out`, or `no-access`
(with the `visitor`'s `display` and `email`): someone the issuer signed in who has no seat here,
when the read says so. `parseSessionState(body)` reads an answer the same way. `signInHref(urls,
returnTo, prompt?)` and `switchUserHref(urls, returnTo, prompt?)` build the sign-in addresses;
`prompt` is `login` or `select_account`.

## Importing one element

`import '@substrat-run/elements'` registers every element, and your bundler cannot remove the ones
you do not use. If your app needs only some of them, import those instead:

```ts
import '@substrat-run/elements/user-menu';
```

| Subpath | What it brings |
|---|---|
| `/assistant` | `<sub-assistant>` |
| `/assistant-model` | `AssistantModel` and its helpers, with no element |
| `/app-shell` | `<sub-app-shell>`, and the `<sub-user-menu>` and `<sub-avatar>` it draws |
| `/app-shell-model` | The shell's navigation helpers (`currentItem`, `groupItems`, `placementOf`) and the link rule (`safeHref`), with no element |
| `/avatar` | `<sub-avatar>` |
| `/user-menu` | `<sub-user-menu>`, and the `<sub-avatar>` it draws |
| `/entity-table` | `<sub-entity-table>` |
| `/entity-table-model` | `EntityTableModel` and the table's helpers, with no element |
| `/filter-bar` | `<sub-filter-bar>` |
| `/filter-bar-model` | `FilterBarModel` and the query helpers behind the table's views, filters and search, with no element |
| `/entity-detail` | `<sub-entity-detail>`, and the `<sub-entity-table>` its related lists are |
| `/entity-detail-model` | `EntityDetailModel` and the detail's pair and related-list helpers, with no element |
| `/activity` | `<sub-activity>` |
| `/activity-model` | `ActivityModel`, the timeline page read and the rows it draws, with no element |
| `/row-menu` | `<sub-row-menu>`, the menu the table's `context-menu` opens |
| `/row-menu-model` | The menu's entries, when the browser's own menu is kept, placement and long press, with no element |
| `/chart` | `<sub-chart>` |
| `/chart-model` | The chart's read, limits, layout, table and the tile's trend, with no element |
| `/stat-tile` | `<sub-stat-tile>` |
| `/attachments` | `<sub-attachments>` |
| `/attachments-model` | `AttachmentsModel`, the upload queue and the preview list behind it, with no element |
| `/date-input` | `<sub-date-input>` |
| `/date-input-model` | The date input's calendar and date-reading helpers, with no element |
| `/reference-picker` | `<sub-reference-picker>` |
| `/entity-form` | `<sub-entity-form>`, and the date input and reference picker it draws |
| `/entity-form-model` | `EntityFormModel` and the form's payload and error helpers, with no element |
| `/reference-picker-model` | `ReferencePickerModel` and its source types, with no element |
| `/session` | `sessionAt` and the session helpers, with no element |

Each of these exports what its own module declares. `import type` from the package root is always
free, because a type never reaches the bundle, so `import type { Session } from
'@substrat-run/elements'` is fine beside any of them.

## Themes

`themes/base.css` is Web Awesome's default theme. `themes/ledger.css` (dense, flat, cool) and
`themes/atelier.css` (warm, serif headings, roomy) are classes over it: put `sub-theme-ledger` on
`<html>`, and `wa-dark` for dark mode. A theme is token values only, so it never reaches into a
component.

## JSX types

`import type {} from '@substrat-run/elements/jsx'` types every `wa-*` element for a React or
Preact app, as soon as it is imported. Web Awesome's own JSX types need `skipLibCheck` to compile today.

The `sub-*` elements are a type you opt into, so nothing applies until your app writes one line. In
React 18 (the version this was compiled against):

```ts
import type { SubstratElementsJsx } from '@substrat-run/elements/jsx';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements extends SubstratElementsJsx<React.HTMLAttributes<HTMLElement> & { ref?: React.Ref<HTMLElement> }> {}
  }
}
```

The argument is what your framework gives every element (`className`, `id`, `ref`, `children`, event
handlers); the type adds each `sub-*` element's own properties and, for those holding a string, number or
boolean, their attributes, written in kebab-case (`page-size` for `pageSize`). An element's internal state
is in neither. Objects and functions (`columns`, `source`) are properties only; React 18 sets an unknown
property as an attribute, so hand those over through a ref.

Your own entry for a tag replaces this one for that tag, and has to agree with it wherever both name a
member (TypeScript reports a conflict as "incorrectly extends"). To keep your own entry for a tag, leave
that tag out of the type you extend:

```ts
interface IntrinsicElements extends Omit<SubstratElementsJsx<Host>, 'sub-entity-table'> {
  'sub-entity-table': MyEntityTableAttributes;
}
```

The tags are read off the `HTMLElementTagNameMap` each element declares. A new element in this package adds
one line to `SubstratElementModules` in `jsx.ts`, and a test fails without it.
