// @vitest-environment jsdom
/**
 * The single-control entries and `/controls`. A suite here registers no Web Awesome control through a
 * bare specifier (`vitest.config.ts` aliases them away: jsdom has no form validation for them to call), so
 * what each entry registers is held by what it imports, read from its source. The last test loads the
 * same components by their resolved file, which the alias does not reach, to see each one register its tag
 * and render without a request.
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

describe('the real components', () => {
  const resolve = (specifier: string) => (import.meta as unknown as { resolve(specifier: string): string }).resolve(specifier);
  const componentFile = (component: string) => resolve(`@awesome.me/webawesome/dist/components/${component}/${component}.js`);

  it('register their tags when loaded by their resolved file, which the alias does not reach', async () => {
    for (const [name, components] of Object.entries(SINGLE)) {
      for (const component of components) await import(/* @vite-ignore */ componentFile(component));
      for (const component of components) expect(customElements.get(`wa-${component}`), `${name}: wa-${component}`).toBeDefined();
    }
  });

  it('draw their own glyphs from the system library only, so rendering one calls no icon host', async () => {
    // jsdom cannot render them (no ElementInternals, no dialog), and a shim would test behaviour no browser has,
    // so the templates are read: every <wa-icon> each component and the chunks it loads can draw.
    const fs = (await import(/* @vite-ignore */ 'node:fs/promises')) as unknown as { readFile(url: URL, encoding: 'utf8'): Promise<string> };
    const loaded = new Map<string, string>();
    const read = async (url: URL): Promise<void> => {
      if (loaded.has(url.href)) return;
      const text = await fs.readFile(url, 'utf8');
      loaded.set(url.href, text);
      for (const [, spec] of text.matchAll(/^import\s+(?:[^;]*?from\s+)?"(\.[^"]+)";?$/gm)) await read(new URL(spec!, url));
    };
    for (const components of Object.values(SINGLE)) for (const component of components) await read(new URL(componentFile(component)));
    // Not a template: the button's console warning quotes `<wa-icon label="...">`.
    const tags = [...loaded.values()].flatMap((text) => text.match(/<wa-icon[^>]*>/g) ?? []).filter((tag) => tag !== '<wa-icon label="...">');
    expect(tags.length).toBeGreaterThan(0);
    expect(tags.filter((tag) => !/library="system"/.test(tag))).toEqual([]);
  });
});
