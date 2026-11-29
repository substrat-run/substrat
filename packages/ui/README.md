# @substrat-run/ui

Substrat design-system primitives — the shared React component library + tokens, reused by the
[Console](https://substrat.net/platform/console) and the
[Dashboard](https://substrat.net/platform/dashboard).

**Internal to this monorepo — not published to npm.** Its consumers are private apps
(`apps/console`, `apps/dashboard/web`, `apps/builder/web` and three demo apps) and depend on it
through the workspace.

## What's in it

- **`@substrat-run/ui/wa`** — the controls, tables and dialogs, drawn by Web Awesome and
  `<sub-entity-table>` through `@substrat-run/elements`: `Button`, `IconButton`, `Input`,
  `Textarea`, `Select`, `SelectBox`, `Checkbox`, `RadioGroup`, `Switch`, `Segmented`,
  `Dropdown`, `Tabs`, `Table`, `Dialog`, `Toast`, `Card`, `Badge`, `Tag`, `Breadcrumbs`,
  `AccountMenu`, `Assistant`, `RequestView`. An app using them imports
  `@substrat-run/ui/wa/register` and `@substrat-run/ui/wa.css` once.
- **The root export** — what has no Web Awesome counterpart, in plain React with inline
  styles: the app shell (`AppShell`, `SideNav`, `SearchPill`, `Avatar`), the page layout
  (`Page`, `PageHeader`, `DetailHeader`, `Row`, `GridTable`, `LinkTabs`), `KeyValue`,
  `EmptyState`, `Skeleton`, `SupportWidget` and an `icons` set. It also keeps a plain
  `Button`, `IconButton`, `Badge` and `Switch` for the apps that register no Web Awesome.
- **Hooks** — `useAutoRefresh`, the shared revalidation helper: refetch on focus and
  visibility, a slow poll, and an explicit `revalidate()` for a re-click of the current
  selection. Its header states the revalidate-and-deny contract a vertical's `load()`
  keeps (#801); `startAutoRefresh` is the DOM-free scheduling underneath it. `useRequest`
  holds one read as a `RequestState`.
- **Tokens** — `colors`, `spacing`, `typography`, `effects`, `fonts` as plain CSS custom
  properties.

## Using it

```ts
import '@substrat-run/ui/wa/register';       // once, before the app renders
import '@substrat-run/ui/styles.css';        // tokens + base styles
import '@substrat-run/ui/wa.css';
import { Button, Table } from '@substrat-run/ui/wa';
import { AppShell, Page } from '@substrat-run/ui';
```

Individual token sheets are reachable at `@substrat-run/ui/tokens/*` for apps that want the
variables without the component styles.

## Source-exported

`exports` points at `src` — the consuming app's Vite build compiles the TSX. There is no build
step here, which is why the apps share components without a publish cycle in between.
