/**
 * What `SubstratElementsJsx` accepts and refuses, held by the compiler: every `@ts-expect-error` below fails
 * `tsc` when the line stops being an error, so a type that goes loose is red. The hand-written JSX blocks it
 * replaced were checked this way by the apps that carried them.
 */
import { describe, expect, it } from 'vitest';
import type { SubstratElementsJsx } from '../src/jsx.js';

type Jsx = SubstratElementsJsx;

const accepted: Jsx['sub-entity-table'][] = [{ label: 'Items', paging: 'pages', density: 'compact' }, { pageSize: 20 }, { 'page-size': 20 }, { 'column-picker': true }];
const chart: Jsx['sub-chart'] = { kind: 'line', 'max-series': 3, maxSeries: 3 };

const shell: Jsx['sub-app-shell'] = { layout: 'top', current: '#/items', brand: 'Orders', 'mobile-breakpoint': '640px' };

// A wrong value, as a property, as its kebab-case attribute, and as an enum member.
// @ts-expect-error pageSize is a number
const wrongProperty: Jsx['sub-entity-table'] = { pageSize: 'ten' };
// @ts-expect-error page-size is a number
const wrongAttribute: Jsx['sub-entity-table'] = { 'page-size': 'ten' };
// @ts-expect-error density is 'comfortable' or 'compact'
const wrongEnum: Jsx['sub-entity-table'] = { density: 'roomy' };

// @ts-expect-error layout is 'side' or 'top'
const wrongShellLayout: Jsx['sub-app-shell'] = { layout: 'left' };

// An element's internal state is neither a property nor an attribute.
// @ts-expect-error `view` is the chart's state
const chartView: Jsx['sub-chart'] = { view: {} };
// @ts-expect-error `table` is the chart's state, a primitive, so it must not be an attribute either
const chartTable: Jsx['sub-chart'] = { table: true };
// @ts-expect-error `width` is the chart's state, a primitive
const chartWidth: Jsx['sub-chart'] = { width: 300 };
// @ts-expect-error `open` is the shell's drawer state
const shellOpen: Jsx['sub-app-shell'] = { open: true };
// @ts-expect-error `here` is the shell's state
const shellHere: Jsx['sub-app-shell'] = { here: null };
// @ts-expect-error `confirming` is the row menu's state
const menuConfirming: Jsx['sub-row-menu'] = { confirming: null };
// @ts-expect-error `menu` is the table's state
const tableMenu: Jsx['sub-entity-table'] = { menu: null };
// @ts-expect-error `confirming` is the attachments panel's state
const attachmentsConfirming: Jsx['sub-attachments'] = { confirming: null };

describe('SubstratElementsJsx', () => {
  it('accepts what an app sets and refuses what it must not (held by tsc, through the @ts-expect-error lines)', () => {
    expect([accepted.length, chart.kind, shell.layout]).toEqual([4, 'line', 'top']);
    void [shellOpen, shellHere, wrongShellLayout, wrongProperty, wrongAttribute, wrongEnum, chartView, chartTable, chartWidth, menuConfirming, tableMenu, attachmentsConfirming];
  });
});
