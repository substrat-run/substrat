/**
 * How one formatted value is drawn, for the table's cell and the detail view's field alike: the
 * text `cellText` made, in the markup its kind calls for. The caller has imported Web Awesome's
 * badge; this draws no component of its own.
 */
import { html, nothing, type TemplateResult } from 'lit';
import type { CellKind, CellText } from '../entity-table-model.js';

export function renderCell(cell: CellText, kind: CellKind | undefined, lang: string, href: string | null | undefined): TemplateResult {
  const body =
    kind === 'badge' && !cell.blank
      ? html`<wa-badge lang=${lang} variant=${cell.tone ?? 'neutral'} appearance="filled">${cell.text}</wa-badge>`
      : kind === 'code' && !cell.blank
        ? html`<code>${cell.text}</code>`
        : cell.text;
  if (href && !cell.blank) return html`<a href=${href} title=${cell.title ?? nothing}>${body}</a>`;
  return html`<span class=${cell.blank ? 'blank' : nothing} title=${cell.title ?? nothing}>${body}</span>`;
}
