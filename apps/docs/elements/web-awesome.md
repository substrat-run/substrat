# Web Awesome

[Web Awesome](https://webawesome.com) is the component library under the elements. Its free core
is MIT-licensed web components, built to be themed through CSS tokens. It gives a Substrat app
the form controls, and its token system is what makes [theming](/elements/theming) work the same
everywhere. The elements are [Lit](https://lit.dev) components built on top of it.

## The controls

One import registers the controls we use in Substrat apps:

```ts
import '@substrat-run/elements/controls';
```

| Group | Controls |
|---|---|
| Actions | `wa-button`, `wa-dropdown`, `wa-dropdown-item` |
| Forms | `wa-input`, `wa-textarea`, `wa-select`, `wa-option`, `wa-checkbox`, `wa-switch`, `wa-radio`, `wa-radio-group` |
| Feedback | `wa-callout`, `wa-spinner`, `wa-tag`, `wa-badge` |
| Layout | `wa-card`, `wa-details`, `wa-dialog`, `wa-divider`, `wa-tab-group`, `wa-tab`, `wa-breadcrumb`, `wa-breadcrumb-item`, `wa-tree`, `wa-tree-item` |

```html
<wa-input label="Name" required></wa-input>
<wa-select label="Status">
  <wa-option value="open">Open</wa-option>
  <wa-option value="closed">Closed</wa-option>
</wa-select>
<wa-button variant="brand">Save</wa-button>
```

The list is short on purpose. It's the vocabulary a person or an agent writes screens in, and a
short list is one nobody has to guess at.

## Six more, one at a time

`/controls` stays as it is, and an app that imports it carries none of these. The six below each have an
entry of their own that registers the control and its item and nothing else, with no wrapper and no API of
ours. They come from the copy of Web Awesome this package depends on, so the page holds one copy of each
element (two copies of an element throw on load):

| Import | Registers | Adds, on top of `/controls` and the root (minified / gzipped) |
|---|---|---|
| `@substrat-run/elements/controls/accordion` | `wa-accordion`, `wa-accordion-item` | +13.0 / +2.3 KiB |
| `@substrat-run/elements/controls/drawer` | `wa-drawer` | +11.7 / +2.5 KiB |
| `@substrat-run/elements/controls/toast` | `wa-toast`, `wa-toast-item` | +17.7 / +3.9 KiB |
| `@substrat-run/elements/controls/tooltip` | `wa-tooltip` | +10.2 / +2.3 KiB |
| `@substrat-run/elements/controls/pagination` | `wa-pagination` | +15.0 / +3.2 KiB |
| `@substrat-run/elements/controls/number-input` | `wa-number-input` | +14.0 / +2.7 KiB |

All six together add +81.5 / +16.1 KiB. Each is typed by `@substrat-run/elements/jsx`, with the other
`wa-*` elements. `/controls` itself holds the 25 in the table above (+66.7 / +12.3 KiB over the root).

There is no `icon` entry: the package root already registers `wa-icon`, because the table, the detail view and
the row menu draw with it. `<wa-icon name="…">` in Web Awesome's default library is fetched by the visitor's
browser from a Font Awesome server when the page runs, which is also true of a row action's `icon` given as
a name. `<wa-icon src="…">` with an SVG of your own calls nobody, and so do the glyphs the controls above
draw themselves (all from the `system` library, which a test holds). Prefer `src`.

## Anything else from the free core

The rest of the free core (cards, carousels and more) is imported directly, at the version this package
depends on, and takes the same theme because it reads the same tokens:

```ts
import '@awesome.me/webawesome/dist/components/carousel/carousel.js';
```

## Testing screens built on them

Test a screen that uses these controls in a real browser, with
[Vitest's browser mode](https://vitest.dev/guide/browser/). jsdom lacks parts of the platform that
Web Awesome needs, such as `HTMLDialogElement.showModal()`, `ElementInternals` for form controls
and `IntersectionObserver`, and shimming them makes a test pass on behaviour no browser has.

## Free and Pro

Web Awesome also sells a Pro tier, which includes its data grid, date picker, theme builder and
patterns. `@substrat-run/elements` uses none of it, so nothing here needs a licence. Nothing stops
you from buying Pro for your own screens: it's a separate choice, and it reads the same tokens.

`<sub-entity-table>` isn't a replacement for Pro's data grid. A data grid is a general component
that can sort and filter rows it's given. The table is built around one server-side read: the
query goes to your API, and it knows what a Substrat read answers, from keyset links to 403s.
