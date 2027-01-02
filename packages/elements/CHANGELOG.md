# @substrat-run/elements

## 0.15.7

### Patch Changes

- Updated dependencies [4c84389]
- Updated dependencies [4c84389]
- Updated dependencies [4c84389]
- Updated dependencies [c92e349]
- Updated dependencies [c92e349]
- Updated dependencies [483fbdd]
- Updated dependencies [c92e349]
- Updated dependencies [cdc0570]
- Updated dependencies [c92e349]
- Updated dependencies [4b125f4]
  - @substrat-run/contracts@0.301.0

## 0.15.6

### Patch Changes

- Updated dependencies [ac93a15]
- Updated dependencies [181b19d]
- Updated dependencies [61000f8]
- Updated dependencies [340787a]
- Updated dependencies [6c4c9eb]
- Updated dependencies [e775f4e]
- Updated dependencies [c7faa4d]
- Updated dependencies [e8c3de6]
- Updated dependencies [88ac57c]
  - @substrat-run/contracts@0.300.0

## 0.15.5

### Patch Changes

- Updated dependencies [4355319]
- Updated dependencies [0e8cacf]
- Updated dependencies [768d4c5]
- Updated dependencies [d4ebb3a]
  - @substrat-run/contracts@0.299.0

## 0.15.4

### Patch Changes

- Updated dependencies [84a5792]
- Updated dependencies [1bfa562]
- Updated dependencies [43f73e0]
- Updated dependencies [0387215]
- Updated dependencies [b7b090e]
- Updated dependencies [ba25109]
- Updated dependencies [bb6d267]
- Updated dependencies [029464d]
  - @substrat-run/contracts@0.298.0

## 0.15.3

### Patch Changes

- d83129b: `<sub-assistant>` keeps following an answer for a reader who scrolls to just short of its end.
- 901018d: `<sub-assistant>`'s text box is at least 16px on a touch screen, so Safari on a phone does not zoom in on it.
- Updated dependencies [840f478]
- Updated dependencies [93ba9b1]
- Updated dependencies [7499e3b]
- Updated dependencies [b1c6735]
- Updated dependencies [8346f3e]
- Updated dependencies [76e9c05]
- Updated dependencies [812b9cc]
- Updated dependencies [d636999]
- Updated dependencies [66a4ba3]
- Updated dependencies [509b768]
- Updated dependencies [ad31b8b]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [e8185ac]
- Updated dependencies [753904b]
- Updated dependencies [d636999]
- Updated dependencies [6eb27f5]
- Updated dependencies [f019d66]
- Updated dependencies [d636999]
- Updated dependencies [4061bd6]
- Updated dependencies [96f0143]
- Updated dependencies [330e1b2]
- Updated dependencies [d636999]
- Updated dependencies [f4dc41d]
- Updated dependencies [8bd0a23]
  - @substrat-run/contracts@0.297.0

## 0.15.2

### Patch Changes

- Updated dependencies [0a1a47f]
- Updated dependencies [b3ce7d0]
- Updated dependencies [0a1a47f]
- Updated dependencies [0a1a47f]
- Updated dependencies [a0ed486]
- Updated dependencies [8be06d9]
  - @substrat-run/contracts@0.296.0

## 0.15.1

### Patch Changes

- Updated dependencies [d54fb0e]
- Updated dependencies [adc5505]
- Updated dependencies [25602b3]
- Updated dependencies [7d695f3]
- Updated dependencies [8393ef7]
- Updated dependencies [686437a]
- Updated dependencies [0e6addb]
- Updated dependencies [686437a]
- Updated dependencies [7b36667]
- Updated dependencies [d57ed61]
  - @substrat-run/contracts@0.295.0

## 0.15.0

### Minor Changes

- 9374b9c: `<sub-activity>`: one record's timeline, newest first, a page at a time — what happened, when and by whom. The app's read is passed as a function (`source.load`); an entry is `{ id, type, occurredAt, who? }` with `who` the words to show, decided by the app's operation per caller, and an entry without one reads "Someone", and an event type without a label from the app reads "made a change". At `@substrat-run/elements/activity` and `/activity-model`; `ActivityLabels` and `registerActivityLabels` for its words.
- ede3f7e: `<sub-app-shell>`: the frame of an app on Web Awesome's `wa-page`, with a header carrying `<sub-user-menu>`, a sidebar or top navigation that becomes a drawer on a narrow screen, and the page area; `AppShellLabels` and `registerAppShellLabels` for its words, at `@substrat-run/elements/app-shell` only, not in the root import, with its logic at `/app-shell-model`.
- 39f0070: `<sub-attachments>`: one record's files — the list, an upload through a link the app mints, a preview for a fixed list of safe types, and a remove. The app's list route and mint operation are passed as functions (`source`); each upload mints right before it, a 410 mints once more, and 413, 415, 410, 403 and a lost network each say so on their file. At `@substrat-run/elements/attachments` and `/attachments-model`; `AttachmentsLabels` and `registerAttachmentsLabels` for its words.
- 985a6a6: `<sub-chart>` and `<sub-stat-tile>`: a bar or line chart and a one-number tile with its trend, drawn as SVG with no charting library. The app's own aggregate is passed as a function (`source.load`); values stay decimal strings, the same numbers are always a table, series differ by dash, pattern and mark as well as colour, and a chart past its limits says so instead of dropping points. At `@substrat-run/elements/chart`, `/chart-model` and `/stat-tile`; `registerChartLabels` and `registerStatTileLabels` for their words.
- ae30017: `@substrat-run/elements/controls/<name>` for `accordion`, `drawer`, `toast`, `tooltip`, `pagination` and `number-input`: each registers one Web Awesome control and its item, from the copy this package depends on. `/controls` is unchanged.
- 14d9eb4: `<sub-entity-detail>`: one record's read view, with its fields as label/value pairs in the table's kinds and formatting, its related lists as embedded `<sub-entity-table>`s and the table's `RowAction`s on it; loading, not found, not allowed and failed are told apart. At `@substrat-run/elements/entity-detail` only, not in the root import, with its logic at `/entity-detail-model`; `EntityDetailLabels` and `registerEntityDetailLabels` for its words.
- b99d21e: `<sub-filter-bar>`: the views, equality filters and search of a read, bound to a `TableQuery` and usable outside the table. It is the table's own toolbar, moved out so the table draws it rather than a copy; the table looks and behaves as before, and also takes a `query` set after its first read. It keeps no query: it sends the next one (`sub-filter-change`) for whoever holds the state. At `@substrat-run/elements/filter-bar` and `/filter-bar-model`; `FilterBarLabels` and `registerFilterBarLabels` for its words.
- 1b262e0: `SubstratElementsJsx` at `@substrat-run/elements/jsx`: every `sub-*` element's properties and attributes as a JSX type an app opts into with one line, read off the elements' own `HTMLElementTagNameMap` entries. `<sub-activity>`, `<sub-chart>`, `<sub-row-menu>` and `<sub-stat-tile>` now declare theirs.
- 7b8491f: `RowAction.confirm`: one rule for whether the table asks before an action runs. `true` asks from the row's buttons, "More", the bulk bar (once, with the count) and the row menu; `false` asks nowhere; absent keeps today's behaviour (the menu asks for a danger action, the buttons do not).
- 610c984: `<sub-entity-table context-menu>`: a menu of the row's actions at a right-click, the menu key or a long touch press, with the browser's own menu kept for links, inputs and selected text, and a danger action asking first (the row's buttons do not ask, so an app that asks inside `run()` asks twice from the menu). `RowAction.allowed(row)` (synchronous) narrows it per row. `<sub-row-menu>` at `@substrat-run/elements/row-menu` and `/row-menu-model`; `registerRowMenuLabels` for its words.
- 721fb23: A sign-in that gives someone no access here ends on the host's own page (who they are signed in as, what to do) instead of back on an app page that still says "sign in"; `noAccessPage: false` opts out.
  With `unbound`, `/api/me` answers `no-access` (with `ownerSeatUnclaimed`, `ownerAddressReserved`) to a signed-in person an unclaimed owner seat did not seat, instead of `needs-setup`.
  `<sub-auth-gate>` says when the owner seat is reserved for the address the app was installed with, without naming it.
  A scaffolded project opts in to `unbound` through `src/door.ts`.

### Patch Changes

- 10de5af: `<sub-attachments>`: every upload is told to the app however it ends — `sub-attachment-uploaded` and the new `sub-attachment-failed` carry the file's name (and the reason) and the `source` it was added under, so a file added before the element was bound to another record still reaches the app. A retry after a lost reply reads the list first and does not send a file the list already holds a record of with the same `sha256`.
- 14d9eb4: A table cell's link is drawn only for a web, mail or phone address.
- Updated dependencies [8402f91]
- Updated dependencies [255c2cf]
- Updated dependencies [a28b7fd]
- Updated dependencies [b1501d1]
- Updated dependencies [b215de7]
- Updated dependencies [c7bcf32]
- Updated dependencies [29dd4a2]
- Updated dependencies [33199d9]
- Updated dependencies [60eaa24]
  - @substrat-run/contracts@0.294.0

## 0.14.13

### Patch Changes

- Updated dependencies [2840c18]
- Updated dependencies [fa0059f]
- Updated dependencies [0f4d7e0]
- Updated dependencies [76b91ff]
- Updated dependencies [aa84aa8]
- Updated dependencies [0f4d7e0]
- Updated dependencies [64771e3]
- Updated dependencies [0be1dcd]
- Updated dependencies [98d7898]
- Updated dependencies [abd45a0]
- Updated dependencies [0f4d7e0]
- Updated dependencies [ac1843a]
- Updated dependencies [a2fd25f]
- Updated dependencies [c241505]
- Updated dependencies [76b91ff]
- Updated dependencies [76b91ff]
- Updated dependencies [be108bd]
- Updated dependencies [a117541]
  - @substrat-run/contracts@0.293.0

## 0.14.12

### Patch Changes

- Updated dependencies [761b652]
- Updated dependencies [97be55e]
- Updated dependencies [3c69403]
- Updated dependencies [a3cf95f]
- Updated dependencies [e7fb2d3]
- Updated dependencies [e0e7f2a]
  - @substrat-run/contracts@0.292.0

## 0.14.11

### Patch Changes

- Updated dependencies [da86dc0]
  - @substrat-run/contracts@0.291.0

## 0.14.10

### Patch Changes

- Updated dependencies [2d63b53]
- Updated dependencies [534597b]
- Updated dependencies [22e6418]
- Updated dependencies [947427e]
- Updated dependencies [22eb489]
  - @substrat-run/contracts@0.290.0

## 0.14.9

### Patch Changes

- Updated dependencies [c8e76dd]
- Updated dependencies [f10ebe8]
- Updated dependencies [6fe27cc]
- Updated dependencies [efec327]
- Updated dependencies [c520326]
  - @substrat-run/contracts@0.289.0

## 0.14.8

### Patch Changes

- Updated dependencies [4cc6657]
- Updated dependencies [9b3aad2]
- Updated dependencies [2d0d332]
  - @substrat-run/contracts@0.288.0

## 0.14.7

### Patch Changes

- Updated dependencies [0d97032]
  - @substrat-run/contracts@0.287.0

## 0.14.6

### Patch Changes

- Updated dependencies [2bf8145]
  - @substrat-run/contracts@0.286.0

## 0.14.5

### Patch Changes

- Updated dependencies [127da4e]
  - @substrat-run/contracts@0.285.0

## 0.14.4

### Patch Changes

- Updated dependencies [79a0e80]
- Updated dependencies [24578bc]
- Updated dependencies [666646d]
- Updated dependencies [3ecd905]
- Updated dependencies [b3bb51f]
  - @substrat-run/contracts@0.284.0

## 0.14.3

### Patch Changes

- Updated dependencies [b50cd80]
- Updated dependencies [ce347d4]
- Updated dependencies [1d32913]
- Updated dependencies [2e9f3c8]
- Updated dependencies [86114f7]
- Updated dependencies [79daa62]
- Updated dependencies [8d3530d]
- Updated dependencies [97e5d08]
  - @substrat-run/contracts@0.283.0

## 0.14.2

### Patch Changes

- Updated dependencies [ed1a82f]
- Updated dependencies [4523e1f]
- Updated dependencies [e8a1f15]
- Updated dependencies [a5ad15a]
- Updated dependencies [035cd88]
- Updated dependencies [4454e00]
- Updated dependencies [ac5928e]
- Updated dependencies [01e4e7e]
  - @substrat-run/contracts@0.282.0

## 0.14.1

### Patch Changes

- Updated dependencies [6eb82da]
- Updated dependencies [d837ebc]
- Updated dependencies [103d2e7]
  - @substrat-run/contracts@0.281.0

## 0.14.0

### Minor Changes

- 2469f6a: `<sub-entity-form>`: a form for one entity from a list of fields, with the server's refusals on the fields they name and the 412 round trip (part of #4637).

### Patch Changes

- Updated dependencies [39f9424]
- Updated dependencies [6d2532f]
- Updated dependencies [741077c]
- Updated dependencies [0a8ebea]
- Updated dependencies [af4c31f]
- Updated dependencies [ca17eeb]
- Updated dependencies [ed557c0]
- Updated dependencies [246ded4]
- Updated dependencies [1aea606]
  - @substrat-run/contracts@0.280.0

## 0.13.0

### Minor Changes

- b0c1535: `<sub-date-input>` (`@substrat-run/elements/date-input`): a date, a date and time, or a range, typed or picked from a calendar popover, on Web Awesome's free core. It reads a typed date in the page's language, offers `min` and `max`, follows the ARIA date-picker dialog pattern, and is form-associated. `/date-input-model` holds the calendar and date-reading helpers with no DOM.
- 2b6d49c: `<sub-reference-picker>` (`@substrat-run/elements/reference-picker`): a searchable combobox for a reference field. It reads a table's source as the person types, pages on scroll, shows the referenced row's label, and is form-associated. `ReferencePickerModel` (`/reference-picker-model`) is its logic with no DOM.
- 8ad8aa1: `<sub-auth-gate>` says what to do when the app's owner seat can only be claimed from the dashboard (`/api/me` answers `needs-setup` with no first sign-in open and no address reserved, #3723): "isn't set up yet — whoever installed it claims it by opening it from the dashboard". It no longer sends that visitor to the issuer, where a sign-in binds nobody. `SessionStore` marks that `signed-out` state `seatClosed`; the read itself is unchanged and tells an outsider nothing it did not.

### Patch Changes

- 48d6d6e: `<sub-assistant>` and `AssistantModel` are held to a gzipped size budget in the package's own suite.
- Updated dependencies [a62439e]
- Updated dependencies [75a34a0]
- Updated dependencies [defc3e5]
- Updated dependencies [fd57ead]
- Updated dependencies [58ae1d0]
- Updated dependencies [cf532aa]
  - @substrat-run/contracts@0.279.0

## 0.12.0

### Minor Changes

- 8b85ddc: `<sub-auth-gate>` in elements: shows the app to someone signed in, sends anyone else straight to sign in, and draws a screen only where a redirect cannot work (just signed out, signed in without a seat, a failed sign-in, the loop guard). `SessionState` gains a `no-access` phase, and `signInHref`/`switchUserHref` take a `prompt`. A failed sign-in now returns to the page it started on with `auth_error=<code>` (`LoginError` in oidc-rp). `workerDoor` takes `unbound: true`, which a door declaration may carry.

### Patch Changes

- Updated dependencies [b12ef4f]
- Updated dependencies [1e4ce35]
- Updated dependencies [544ca3a]
- Updated dependencies [e033bb3]
- Updated dependencies [42c252d]
- Updated dependencies [accc763]
- Updated dependencies [26fb7ea]
- Updated dependencies [d8a2234]
- Updated dependencies [a352869]
- Updated dependencies [fbe3bb9]
- Updated dependencies [e2a4ca1]
- Updated dependencies [f52b6a2]
- Updated dependencies [6376985]
- Updated dependencies [1890afb]
- Updated dependencies [70a4df5]
- Updated dependencies [1c28bc4]
- Updated dependencies [b629a68]
- Updated dependencies [692ecdb]
- Updated dependencies [8b85ddc]
- Updated dependencies [d99e9f2]
- Updated dependencies [a7ba5b2]
  - @substrat-run/contracts@0.278.0

## 0.11.41

### Patch Changes

- Updated dependencies [db39f7e]
- Updated dependencies [52b7dda]
- Updated dependencies [b177de0]
- Updated dependencies [f51e41b]
- Updated dependencies [e5d8d49]
- Updated dependencies [91c16d6]
- Updated dependencies [7f75584]
- Updated dependencies [33f1325]
- Updated dependencies [860a552]
- Updated dependencies [56792c3]
- Updated dependencies [9605f74]
- Updated dependencies [4115155]
  - @substrat-run/contracts@0.277.0

## 0.11.40

### Patch Changes

- Updated dependencies [a67af49]
- Updated dependencies [27e0ee9]
  - @substrat-run/contracts@0.276.0

## 0.11.39

### Patch Changes

- Updated dependencies [6d3c8bb]
- Updated dependencies [3e1fdd1]
- Updated dependencies [c8375c3]
- Updated dependencies [f20b754]
- Updated dependencies [bc1c317]
  - @substrat-run/contracts@0.275.0

## 0.11.38

### Patch Changes

- 6e8969b: Routine dependency updates (`@babel/parser`, `@awesome.me/webawesome` 3.16, `ai` 7.1.15).

## 0.11.37

### Patch Changes

- Updated dependencies [9c5d997]
  - @substrat-run/contracts@0.274.0

## 0.11.36

### Patch Changes

- Updated dependencies [c6125f0]
  - @substrat-run/contracts@0.273.0

## 0.11.35

### Patch Changes

- Updated dependencies [c580b71]
  - @substrat-run/contracts@0.272.0

## 0.11.34

### Patch Changes

- Updated dependencies [ca03b79]
  - @substrat-run/contracts@0.271.0

## 0.11.33

### Patch Changes

- Updated dependencies [63567b2]
- Updated dependencies [1c1f8b2]
  - @substrat-run/contracts@0.270.0

## 0.11.32

### Patch Changes

- Updated dependencies [4e16fa6]
- Updated dependencies [98bd6ec]
- Updated dependencies [3000ec6]
  - @substrat-run/contracts@0.269.0

## 0.11.31

### Patch Changes

- Updated dependencies [489f482]
- Updated dependencies [e9c85d9]
- Updated dependencies [a663d11]
- Updated dependencies [49fc167]
- Updated dependencies [df42c04]
- Updated dependencies [3035ad1]
- Updated dependencies [0f2e02b]
- Updated dependencies [ebce816]
- Updated dependencies [def1831]
- Updated dependencies [1967b93]
- Updated dependencies [09d4bd8]
- Updated dependencies [3919acb]
- Updated dependencies [bb4d9bb]
- Updated dependencies [36b724a]
- Updated dependencies [10a7313]
- Updated dependencies [14fcab4]
- Updated dependencies [55f7ff5]
- Updated dependencies [3a5d040]
- Updated dependencies [62b9d50]
- Updated dependencies [8cac15a]
  - @substrat-run/contracts@0.268.0

## 0.11.30

### Patch Changes

- Updated dependencies [fd2bd5f]
- Updated dependencies [35ec5b7]
- Updated dependencies [0f90784]
- Updated dependencies [51beb9f]
- Updated dependencies [d2f45f6]
- Updated dependencies [5234ee7]
- Updated dependencies [1cd2aa7]
- Updated dependencies [2b77211]
- Updated dependencies [d00921f]
- Updated dependencies [543d2f2]
  - @substrat-run/contracts@0.267.0

## 0.11.29

### Patch Changes

- Updated dependencies [9d2744b]
- Updated dependencies [30a9eb0]
  - @substrat-run/contracts@0.266.0

## 0.11.28

### Patch Changes

- Updated dependencies [ab1d8f4]
- Updated dependencies [8ff7946]
- Updated dependencies [8a22d8a]
- Updated dependencies [d5b3442]
- Updated dependencies [2d1e228]
- Updated dependencies [3792ee8]
- Updated dependencies [d5d73ac]
- Updated dependencies [fc97662]
- Updated dependencies [d26478d]
- Updated dependencies [f57eef5]
- Updated dependencies [40b9512]
- Updated dependencies [56ed8fe]
- Updated dependencies [98c6d9f]
- Updated dependencies [9dd7fe1]
- Updated dependencies [1c80600]
- Updated dependencies [edca19a]
- Updated dependencies [02a5771]
- Updated dependencies [126ac06]
- Updated dependencies [4f2c4fe]
- Updated dependencies [5d4144b]
- Updated dependencies [c00fc0c]
- Updated dependencies [69cc2ac]
- Updated dependencies [6b3df3e]
- Updated dependencies [aae44b9]
  - @substrat-run/contracts@0.265.0

## 0.11.27

### Patch Changes

- Updated dependencies [fd59c8d]
- Updated dependencies [c29549e]
- Updated dependencies [7250c66]
- Updated dependencies [c0e7cef]
- Updated dependencies [5603d00]
- Updated dependencies [fc055b6]
- Updated dependencies [ae542e2]
- Updated dependencies [72945ae]
- Updated dependencies [c72ebd3]
- Updated dependencies [d561e17]
- Updated dependencies [5b6b6a7]
- Updated dependencies [15c8e10]
- Updated dependencies [186bf65]
  - @substrat-run/contracts@0.264.0

## 0.11.26

### Patch Changes

- Updated dependencies [39fbd5d]
- Updated dependencies [06c68d8]
- Updated dependencies [175d316]
- Updated dependencies [9cff2d3]
- Updated dependencies [e36b63b]
- Updated dependencies [477bc89]
  - @substrat-run/contracts@0.263.0

## 0.11.25

### Patch Changes

- Updated dependencies [982b7b0]
- Updated dependencies [59d7da9]
- Updated dependencies [e093f4c]
  - @substrat-run/contracts@0.262.0

## 0.11.24

### Patch Changes

- Updated dependencies [fca8335]
  - @substrat-run/contracts@0.261.0

## 0.11.23

### Patch Changes

- Updated dependencies [edaa457]
- Updated dependencies [864118e]
- Updated dependencies [8597299]
- Updated dependencies [ba7cf2d]
  - @substrat-run/contracts@0.260.0

## 0.11.22

### Patch Changes

- Updated dependencies [a60d8bf]
- Updated dependencies [6ef7c6c]
- Updated dependencies [2969d4f]
- Updated dependencies [e43f657]
  - @substrat-run/contracts@0.259.0

## 0.11.21

### Patch Changes

- Updated dependencies [1d8617a]
  - @substrat-run/contracts@0.258.0

## 0.11.20

### Patch Changes

- Updated dependencies [6589d68]
- Updated dependencies [29a41f3]
- Updated dependencies [60d1432]
- Updated dependencies [68e95a6]
- Updated dependencies [31df219]
- Updated dependencies [49ab03a]
  - @substrat-run/contracts@0.257.0

## 0.11.19

### Patch Changes

- Updated dependencies [dc3b321]
- Updated dependencies [8be7d9e]
- Updated dependencies [244f40a]
- Updated dependencies [244f40a]
  - @substrat-run/contracts@0.256.0

## 0.11.18

### Patch Changes

- Updated dependencies [38662bd]
- Updated dependencies [22a9c68]
- Updated dependencies [7e21262]
- Updated dependencies [b2e6275]
- Updated dependencies [b2e6275]
- Updated dependencies [3b74595]
- Updated dependencies [2224604]
- Updated dependencies [91068a5]
- Updated dependencies [b18c31a]
- Updated dependencies [47e9645]
- Updated dependencies [c383787]
- Updated dependencies [2eedf53]
  - @substrat-run/contracts@0.255.0

## 0.11.17

### Patch Changes

- Updated dependencies [cd15762]
- Updated dependencies [1240470]
- Updated dependencies [a325431]
- Updated dependencies [80065ec]
- Updated dependencies [b5437b5]
- Updated dependencies [8c78b04]
- Updated dependencies [99644ce]
- Updated dependencies [38d1f87]
- Updated dependencies [79ac887]
- Updated dependencies [ce2b854]
- Updated dependencies [c334e0d]
- Updated dependencies [7aad3ed]
- Updated dependencies [00060eb]
- Updated dependencies [dbc41d1]
- Updated dependencies [e793a5b]
- Updated dependencies [54e7cb4]
- Updated dependencies [ee65aed]
- Updated dependencies [2d3255b]
- Updated dependencies [a0a232a]
  - @substrat-run/contracts@0.254.0

## 0.11.16

### Patch Changes

- Updated dependencies [be34991]
- Updated dependencies [6ce4608]
- Updated dependencies [16bd071]
- Updated dependencies [e326f84]
  - @substrat-run/contracts@0.253.0

## 0.11.15

### Patch Changes

- Updated dependencies [586b68e]
- Updated dependencies [9b4fb38]
- Updated dependencies [95ead02]
- Updated dependencies [5b27b96]
  - @substrat-run/contracts@0.252.0

## 0.11.14

### Patch Changes

- Updated dependencies [f44afc9]
- Updated dependencies [89b0727]
- Updated dependencies [22ca6c0]
- Updated dependencies [00afcf5]
- Updated dependencies [cb9640e]
  - @substrat-run/contracts@0.251.0

## 0.11.13

### Patch Changes

- Updated dependencies [a0dce40]
- Updated dependencies [7a8debb]
- Updated dependencies [b1e5c87]
- Updated dependencies [08d3799]
- Updated dependencies [2896605]
- Updated dependencies [91b625f]
- Updated dependencies [60e2c97]
  - @substrat-run/contracts@0.250.0

## 0.11.12

### Patch Changes

- Updated dependencies [3d0fd7a]
- Updated dependencies [7849297]
- Updated dependencies [1ac9295]
- Updated dependencies [3a30ce0]
- Updated dependencies [677cd85]
- Updated dependencies [129bd24]
- Updated dependencies [67748af]
- Updated dependencies [0e7930c]
- Updated dependencies [e077e27]
- Updated dependencies [598be9e]
- Updated dependencies [9ec8648]
- Updated dependencies [252161a]
- Updated dependencies [e6ec6c9]
  - @substrat-run/contracts@0.249.0

## 0.11.11

### Patch Changes

- Updated dependencies [2fd5b6f]
  - @substrat-run/contracts@0.248.0

## 0.11.10

### Patch Changes

- Updated dependencies [2af1c05]
- Updated dependencies [2b7a4dc]
- Updated dependencies [5b670f6]
- Updated dependencies [af3f2f3]
- Updated dependencies [c223c24]
  - @substrat-run/contracts@0.247.0

## 0.11.9

### Patch Changes

- Updated dependencies [d504f6a]
  - @substrat-run/contracts@0.246.0

## 0.11.8

### Patch Changes

- Updated dependencies [5054c19]
- Updated dependencies [353ad2b]
  - @substrat-run/contracts@0.245.0

## 0.11.7

### Patch Changes

- Updated dependencies [88eafb3]
- Updated dependencies [7c6b266]
- Updated dependencies [8d25208]
- Updated dependencies [ec0b09a]
- Updated dependencies [7740fd7]
- Updated dependencies [f650b58]
- Updated dependencies [5b732ab]
- Updated dependencies [9ea4990]
  - @substrat-run/contracts@0.244.0

## 0.11.6

### Patch Changes

- Updated dependencies [64e5134]
- Updated dependencies [feaa989]
- Updated dependencies [9b11546]
  - @substrat-run/contracts@0.243.0

## 0.11.5

### Patch Changes

- Updated dependencies [3c421d6]
- Updated dependencies [49dde95]
- Updated dependencies [5b35ebd]
- Updated dependencies [6a054a9]
- Updated dependencies [04a3c2d]
- Updated dependencies [f676c00]
- Updated dependencies [5bb84bc]
- Updated dependencies [5409069]
- Updated dependencies [0dbdf1d]
- Updated dependencies [e14e07d]
- Updated dependencies [211a6f6]
  - @substrat-run/contracts@0.242.0

## 0.11.4

### Patch Changes

- Updated dependencies [ee5c6c5]
- Updated dependencies [56ec35d]
- Updated dependencies [14c8946]
- Updated dependencies [ae00aed]
- Updated dependencies [eaebbfa]
- Updated dependencies [647fe27]
- Updated dependencies [fa4b20b]
- Updated dependencies [a960fd0]
- Updated dependencies [0f46b43]
  - @substrat-run/contracts@0.241.0

## 0.11.3

### Patch Changes

- Updated dependencies [46f1028]
- Updated dependencies [7ada012]
- Updated dependencies [a656ccd]
- Updated dependencies [059f0e6]
  - @substrat-run/contracts@0.240.0

## 0.11.2

### Patch Changes

- Updated dependencies [902ac00]
- Updated dependencies [1fd6619]
- Updated dependencies [f23ca92]
- Updated dependencies [01b36d3]
  - @substrat-run/contracts@0.239.0

## 0.11.1

### Patch Changes

- Updated dependencies [e3a6b75]
- Updated dependencies [3cfd5e1]
- Updated dependencies [f7f9233]
- Updated dependencies [53795e9]
- Updated dependencies [79bc39d]
- Updated dependencies [b5b3fdf]
- Updated dependencies [edebe33]
- Updated dependencies [ee54a04]
- Updated dependencies [bfd7658]
- Updated dependencies [3b08edb]
  - @substrat-run/contracts@0.238.0

## 0.11.0

### Minor Changes

- 3b5351c: `<sub-entity-table>`: a "Load more" that succeeds after a failed one clears its problem; rows are numbered across pages, and while more rows wait `aria-rowcount` is the server's total + 1 when it gave one and no tree level is open, otherwise -1; `sub-cursor-move` and `select-follows-cursor`; Tab lands on the row the cursor last stood on, or on the first selected row if the cursor has not been in the table. Shift+Down on the last row extends the selection over the row it loads, and a later page's count replaces the first read's. `EntityTableModel.more()` resolves whether it appended a batch. `controls` adds `wa-details`, `wa-tree` and `wa-tree-item`.

### Patch Changes

- Updated dependencies [df6a191]
- Updated dependencies [dbb7b4f]
  - @substrat-run/contracts@0.237.0

## 0.10.21

### Patch Changes

- Updated dependencies [e15f2ae]
  - @substrat-run/contracts@0.236.0

## 0.10.20

### Patch Changes

- Updated dependencies [2f55e01]
- Updated dependencies [5928fc6]
- Updated dependencies [3015eff]
- Updated dependencies [30a6a69]
- Updated dependencies [83f01d3]
- Updated dependencies [009aec8]
  - @substrat-run/contracts@0.235.0

## 0.10.19

### Patch Changes

- Updated dependencies [0cd0ce5]
- Updated dependencies [dbb0db4]
- Updated dependencies [cf6b19a]
- Updated dependencies [6330a09]
- Updated dependencies [fe47c84]
  - @substrat-run/contracts@0.234.0

## 0.10.18

### Patch Changes

- Updated dependencies [afbf6a0]
- Updated dependencies [469e099]
  - @substrat-run/contracts@0.233.0

## 0.10.17

### Patch Changes

- Updated dependencies [96a37a4]
  - @substrat-run/contracts@0.232.0

## 0.10.16

### Patch Changes

- Updated dependencies [33fcd4c]
- Updated dependencies [5df48d4]
- Updated dependencies [eb876b3]
- Updated dependencies [fedc0b9]
- Updated dependencies [f51992b]
  - @substrat-run/contracts@0.231.0

## 0.10.15

### Patch Changes

- Updated dependencies [aa83d58]
  - @substrat-run/contracts@0.230.0

## 0.10.14

### Patch Changes

- Updated dependencies [3c6fc24]
- Updated dependencies [ac408ee]
- Updated dependencies [560f4b5]
  - @substrat-run/contracts@0.229.0

## 0.10.13

### Patch Changes

- Updated dependencies [771d729]
  - @substrat-run/contracts@0.228.0

## 0.10.12

### Patch Changes

- Updated dependencies [0bb7447]
  - @substrat-run/contracts@0.227.0

## 0.10.11

### Patch Changes

- 59136f4: `<sub-user-menu>` no longer draws a double divider when nothing sits between its header and "Sign out", and gives the header more room between the avatar and the name.
- Updated dependencies [5417126]
- Updated dependencies [466355b]
- Updated dependencies [757a159]
- Updated dependencies [741944d]
- Updated dependencies [3722dcf]
- Updated dependencies [b8db919]
- Updated dependencies [3dfbdc0]
  - @substrat-run/contracts@0.226.0

## 0.10.10

### Patch Changes

- Updated dependencies [7560d7e]
- Updated dependencies [c5172a4]
  - @substrat-run/contracts@0.225.0

## 0.10.9

### Patch Changes

- Updated dependencies [9fb1665]
- Updated dependencies [8803a2e]
- Updated dependencies [f35dee5]
  - @substrat-run/contracts@0.224.0

## 0.10.8

### Patch Changes

- Updated dependencies [ac7d2b2]
- Updated dependencies [74f641d]
- Updated dependencies [21c6884]
- Updated dependencies [ded5691]
- Updated dependencies [2bb922f]
  - @substrat-run/contracts@0.223.0

## 0.10.7

### Patch Changes

- Updated dependencies [1641e0e]
- Updated dependencies [4679062]
  - @substrat-run/contracts@0.222.0

## 0.10.6

### Patch Changes

- Updated dependencies [1bbc33e]
- Updated dependencies [72ae27c]
- Updated dependencies [5b5400d]
- Updated dependencies [b38a31b]
- Updated dependencies [c860c25]
- Updated dependencies [5c87f3b]
- Updated dependencies [fde5b4a]
  - @substrat-run/contracts@0.221.0

## 0.10.5

### Patch Changes

- Updated dependencies [5d5f3ed]
- Updated dependencies [289cd2f]
- Updated dependencies [1aa89fd]
  - @substrat-run/contracts@0.220.0

## 0.10.4

### Patch Changes

- Updated dependencies [53a581f]
- Updated dependencies [06cf84b]
- Updated dependencies [69c325b]
- Updated dependencies [f8dc58a]
- Updated dependencies [cf0db46]
- Updated dependencies [232fb4b]
- Updated dependencies [fadc634]
- Updated dependencies [06d2e26]
- Updated dependencies [652bcd2]
- Updated dependencies [0b9b689]
- Updated dependencies [d7e511e]
- Updated dependencies [7c1076e]
- Updated dependencies [f4e617e]
- Updated dependencies [7511bed]
  - @substrat-run/contracts@0.219.0

## 0.10.3

### Patch Changes

- Updated dependencies [c35d74d]
- Updated dependencies [2ede5c9]
- Updated dependencies [70ec2b4]
- Updated dependencies [160b373]
- Updated dependencies [8cfaf7c]
- Updated dependencies [f1c0632]
- Updated dependencies [05279ae]
  - @substrat-run/contracts@0.218.0

## 0.10.2

### Patch Changes

- c371644: Dependency updates: better-sqlite3 13.2.0, @babel/parser 7.29.15, Web Awesome 3.15.0, ai 7.0.179 and its OpenAI-compatible provider 3.0.94.
- Updated dependencies [fd1e996]
- Updated dependencies [18dfdd1]
- Updated dependencies [03cfce7]
- Updated dependencies [eca063b]
- Updated dependencies [5a7c352]
- Updated dependencies [d99ca35]
- Updated dependencies [7585f4b]
- Updated dependencies [d3fd2fe]
- Updated dependencies [d8fbc54]
- Updated dependencies [ad571cd]
- Updated dependencies [2997564]
- Updated dependencies [47b178c]
- Updated dependencies [a7adfc9]
  - @substrat-run/contracts@0.217.0

## 0.10.1

### Patch Changes

- Updated dependencies [0c989be]
- Updated dependencies [dd02b09]
- Updated dependencies [2f73fad]
- Updated dependencies [da60535]
- Updated dependencies [33d7f4e]
- Updated dependencies [80a2aa4]
- Updated dependencies [ac1eb7b]
  - @substrat-run/contracts@0.216.0

## 0.10.0

### Minor Changes

- 24e6ed2: `<sub-entity-table>` and `<sub-user-menu>` take a `labels` property (`EntityTableLabels`, `UserMenuLabels`) covering every word they show or announce, resolved as the element's own labels, then the words registered for its `lang` in Web Awesome's translation registry (`registerEntityTableLabels`, `registerUserMenuLabels`), then English. Each passes its language to the Web Awesome components it draws, and the table formats numbers and dates in it. The table reuses Web Awesome's own words where it has them, so its "Reset to default" now reads "Reset columns" and a column move is announced as "Name moved to position 2 of 5". A `lang` property set on any Substrat element is now honoured, not only the attribute.

### Patch Changes

- Updated dependencies [c4253aa]
- Updated dependencies [d923f9b]
- Updated dependencies [0516ad7]
- Updated dependencies [5db4c15]
- Updated dependencies [1c3b47f]
- Updated dependencies [5f58671]
- Updated dependencies [cc4a402]
- Updated dependencies [7dcef43]
  - @substrat-run/contracts@0.215.0

## 0.9.9

### Patch Changes

- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
  - @substrat-run/contracts@0.214.0

## 0.9.8

### Patch Changes

- Updated dependencies [b6ac54e]
  - @substrat-run/contracts@0.213.0

## 0.9.7

### Patch Changes

- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/contracts@0.212.0

## 0.9.6

### Patch Changes

- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/contracts@0.211.0

## 0.9.5

### Patch Changes

- Updated dependencies [5c87d2a]
  - @substrat-run/contracts@0.210.0

## 0.9.4

### Patch Changes

- Updated dependencies [fa85e62]
  - @substrat-run/contracts@0.209.0

## 0.9.3

### Patch Changes

- Updated dependencies [188d7a2]
  - @substrat-run/contracts@0.208.0

## 0.9.2

### Patch Changes

- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0

## 0.9.1

### Patch Changes

- Updated dependencies [5244ed9]
- Updated dependencies [03d8f69]
- Updated dependencies [866be58]
  - @substrat-run/contracts@0.206.0

## 0.9.0

### Minor Changes

- 7e681ed: `<sub-kanban>`: a column's `colour` is drawn before its label; `sortable="false"` is for a board that keeps no order within a column; every word it shows or announces is replaceable (`labels`) and translatable through Web Awesome's registry (`registerKanbanLabels`); `--sub-kanban-column-grow` lets columns fill a wide board.

### Patch Changes

- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0

## 0.8.11

### Patch Changes

- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/contracts@0.204.0

## 0.8.10

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0

## 0.8.9

### Patch Changes

- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0

## 0.8.8

### Patch Changes

- Updated dependencies [1f564fe]
- Updated dependencies [e210618]
  - @substrat-run/contracts@0.201.0

## 0.8.7

### Patch Changes

- Updated dependencies [53679f8]
- Updated dependencies [5f0276e]
- Updated dependencies [d08db0d]
- Updated dependencies [f648aa8]
  - @substrat-run/contracts@0.200.0

## 0.8.6

### Patch Changes

- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/contracts@0.199.0

## 0.8.5

### Patch Changes

- Updated dependencies [e52951e]
- Updated dependencies [a7d4147]
- Updated dependencies [f57381d]
- Updated dependencies [70d8dc5]
- Updated dependencies [f57381d]
- Updated dependencies [e52951e]
  - @substrat-run/contracts@0.198.0

## 0.8.4

### Patch Changes

- Updated dependencies [2fd76c2]
  - @substrat-run/contracts@0.197.0

## 0.8.3

### Patch Changes

- Updated dependencies [12933eb]
- Updated dependencies [8757b2c]
- Updated dependencies [77ce7f0]
  - @substrat-run/contracts@0.196.0

## 0.8.2

### Patch Changes

- Updated dependencies [7ce7202]
  - @substrat-run/contracts@0.195.0

## 0.8.1

### Patch Changes

- Updated dependencies [0dab770]
  - @substrat-run/contracts@0.194.0

## 0.8.0

### Minor Changes

- 0ed73dd: - contracts: the assistant stream's `source` event takes an optional `kind` (an open string, so a new kind never makes an older reader drop the citation) and `detail` (a short line saying where the source lives).
  - elements: `<sub-assistant>` draws an icon for a source whose `kind` is in `ASSISTANT_SOURCE_KINDS` and its `detail` quietly after the title, with new parts `source-icon` and `source-detail`; `AssistantCitation` carries both.

### Patch Changes

- Updated dependencies [0ed73dd]
- Updated dependencies [15e97c6]
  - @substrat-run/contracts@0.193.0

## 0.7.1

### Patch Changes

- @substrat-run/contracts@0.192.0

## 0.7.0

### Minor Changes

- de3a769: `<sub-kanban>`: cards in columns, moved between states by drag (a tilted lift, an opening gap, auto-scroll, a long press on touch) or by keyboard, with lifecycle refusals, WIP limits, `moveTo`, optimistic saves that roll back on failure, and an inline field for adding a card. `/kanban` and `/kanban-model` subpaths.

## 0.6.1

### Patch Changes

- @substrat-run/contracts@0.191.0

## 0.6.0

### Minor Changes

- 1e8ccbb: `<sub-assistant>`: a conversation with the assistant as one element, with `AssistantModel` beside it at `/assistant-model`.
- 7f8573e: `<sub-entity-table>` can back a list people work in: screen-owned selection with range gestures, double-click and keyboard open, `paging="scroll"`, row action icons and a "More" menu, right-click and drag hooks, and nested rows.

### Patch Changes

- cd1c0d4: `<sub-entity-table>`: a re-read keeps every batch "Load more" added, and "Load more" waits for a re-read in flight instead of appending rows from the old order.
- Updated dependencies [c9db03c]
- Updated dependencies [f0dd3fe]
- Updated dependencies [3c0c8e8]
  - @substrat-run/contracts@0.190.1

## 0.5.0

### Minor Changes

- 42b800b: `@substrat-run/elements/controls` registers `wa-badge`, `wa-breadcrumb`, `wa-card`, `wa-dialog`, `wa-divider`, `wa-tab-group` and `wa-textarea` too, and `themes/base.css` carries `wa-visually-hidden-label`, so an app reaches Web Awesome through this package alone.
- f6ca1e8: Add a subpath per module (`/avatar`, `/user-menu`, `/entity-table`, `/entity-table-model`, `/session`), so an app using one element no longer ships them all.

## 0.4.0

### Minor Changes

- 9735a33: `<sub-entity-table>`: a column can take a `width`, `row-click` fires `sub-row-click` for a click on a row, and `detail` with `expanded` opens a detail row under a row.

## 0.3.0

### Minor Changes

- aedb15c: `session-url=""` on `<sub-user-menu>` and `<sub-avatar>` reads nothing, for a host that sets `session` itself: React sets that property only after the element is connected, so the default URL used to be asked first.

## 0.2.0

### Minor Changes

- 6b1a031: `<sub-entity-table>` reads with a query (`source.read(query)`): sortable headers, views, equality filters, a search mode (`searchViews`), Previous / Next paging with a page-size picker (`paging`, `page-size`), selection with bulk actions, typed cells (`kind`), `render` and light-DOM `mount` cells, `--sub-table-*` tokens, `::part()`s and `density="compact"`. `queryToParams` / `queryFromParams` keep a table's query in the URL, and `column-picker` (opt-in) shows, hides and reorders columns, remembered with `layout-key`.

### Patch Changes

- 30206b7: Ship the Apache-2.0 LICENSE in the package, point `homepage` at its reference page, and clear `dist` before each build so a removed theme is not published.

## 0.1.0

### Minor Changes

- c6654f7: First published release: `<sub-entity-table>`, `<sub-user-menu>`, `<sub-avatar>` and the shared session read, built to `dist` with the themes beside them.
