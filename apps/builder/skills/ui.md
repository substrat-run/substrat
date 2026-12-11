**app/** — built whenever the concept's Screens section names one (only an
explicit "API-only" skips it), in the scaffold, not deferred. `app/` was laid
down from `portal`: a working shell with themes, the user menu, hash routing and
an entity table, so do not copy it again. Rewrite `app/src/screens.ts`,
one screen per line of the Screens section, and set the title in `app/index.html`
and the name in `app/package.json`. The screens call the API through
`app/src/api.generated.ts`, which the host generates from `spec/model.ts` after every
turn: never write or edit it, and never call `fetch`. `acme/add-item` is
`api.addItem({ … })`, typed by the model; an operation the app calls needs an `http`
in the model, or the client has no method for it. Every write goes through
`act(() => api.addItem({ … }))`; every list is a `<sub-entity-table>` with
`.source=${tableOf(api.listItems)}` and `${keptCurrent(reads.listItems({}))}` on the
element; every other read is ``shown(reads.getItem({ id }), (item) => html`…`)``, so a
refusal shows as one. All of them are in `app/src/api.ts`, and they keep what a page
shows current by themselves; write no polling, cache or socket code. A project laid
before this has an `app/src/api.ts` that still exports `invoke`, `pagedRead` and `loaded`,
and no `api.generated.ts`: keep calling those, and write no client. Every control is
a `wa-*` element. A screen offers every action its line in the Screens section names, each as a
visible control: a `wa-button`, a checkbox. So is every operation in spec/model.ts that changes
data, on the screen where §4 of the concept lets someone do it: rename, edit and delete included.
One that only another program calls (the host's join, an operation the invite dialog already
covers) says so in app/src, `// api-only: <operation> — <why>`; the app-writes gate holds both.
An invite to join at a role posts `{ email, roleKey }` to `/api/member-invites`, and its withdraw
button posts to `/api/member-invites/<principal>/withdraw`; the door runs `<ns>/invite-member`
and `<ns>/cancel-invite` itself, so both are api-only.
A row that opens its record does it as the starter's does, `row-click @sub-row-click=${…}` to
a screen with `nav: false`, and a row
click does nothing else: never tick, delete or revoke on a row click. Those, and any action on
one row, are row actions: `.actions` on the table puts each in its row as a button, as the
starter's Delete is, and the table runs it and reloads. What an action changes stays visible in
its row: a tick needs a done column beside it (`{ key: 'done', label: 'Done', kind: 'boolean' }`),
or a person cannot tell a ticked item from an open one. A write made through
`act` reloads every table whose first page it changed, as the starter's add does; never call
`reload()` by hand. Do not add React or
hand-roll a table. Its `build` script is the
`app-build` gate. Keep it in `app/` with its own package.json; the API proxies or
serves it.
