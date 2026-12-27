/**
 * The single-control entries and `/controls`, read from their source. A suite here registers no Web
 * Awesome control (`vitest.config.ts` aliases them away: jsdom has no form validation for them to call),
 * so what each entry registers is held by what it imports; the registration itself, and that nothing
 * defines a tag twice beside `/controls` and the root, was run once against the real components.
 */
import { describe, expect, it } from 'vitest';

declare global {
  interface ImportMeta {
    glob(pattern: string, options: { query: string; import: string; eager: true }): Record<string, string>;
  }
}

const SOURCES = import.meta.glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true });
const source = (name: string) => SOURCES[`../src/${name}.ts`]!;
const componentsOf = (text: string) => [...text.matchAll(/^import '@awesome\.me\/webawesome\/dist\/components\/([a-z-]+)\/([a-z-]+)\.js';$/gm)].map(([, dir, file]) => (dir === file ? dir : `${dir}/${file}`));

/** What each single-control entry brings: a control and its item, never a second control. */
const SINGLE: Record<string, string[]> = {
  accordion: ['accordion', 'accordion-item'],
  drawer: ['drawer'],
  toast: ['toast', 'toast-item'],
  tooltip: ['tooltip'],
  pagination: ['pagination'],
  'number-input': ['number-input'],
};

const CONTROLS = ['badge', 'breadcrumb', 'breadcrumb-item', 'button', 'callout', 'card', 'checkbox', 'details', 'dialog', 'divider', 'dropdown', 'dropdown-item', 'input', 'option', 'radio', 'radio-group', 'select', 'spinner', 'switch', 'tab', 'tab-group', 'tag', 'textarea', 'tree', 'tree-item'];

describe('the single-control entries', () => {
  it.each(Object.entries(SINGLE))('/controls/%s imports its components and nothing else', (name, components) => {
    const text = source(`controls/${name}`);
    expect(componentsOf(text)).toEqual(components);
    expect([...text.matchAll(/^\s*(?:import|export)\b/gm)].length).toBe(components.length);
  });

  it('are none of them in /controls, so an app that imports /controls carries none of them', () => {
    const imported = componentsOf(source('controls'));
    for (const components of Object.values(SINGLE)) for (const component of components) expect(imported).not.toContain(component);
  });

  it('leave /controls exactly as it was: the same 25 components', () => {
    expect(componentsOf(source('controls'))).toEqual(CONTROLS);
  });
});
