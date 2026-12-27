// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';

declare global {
  interface ImportMeta {
    glob(pattern: string): Record<string, () => Promise<unknown>>;
  }
}

const SOURCES = import.meta.glob('../src/*.ts', { query: '?raw', import: 'default', eager: true });
const files = Object.keys(SOURCES).map((path) => path.replace('../src/', ''));
const read = (f: string) => SOURCES[`../src/${f}`]!;

/** Each file that defines a `sub-*` element, with the tag it defines. */
const defined = files.flatMap((f) => [...read(f).matchAll(/customElements\.define\('(sub-[a-z-]+)'/g)].map((m) => ({ file: f.replace(/\.ts$/, ''), tag: m[1]! })));

const ELEMENT_MODULES = import.meta.glob('../src/*.ts');
const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

describe('the typed `sub-*` elements for JSX', () => {
  it('has every defined element in the HTMLElementTagNameMap and in the list the types are read from', () => {
    expect(defined.length).toBeGreaterThan(10);
    const jsx = read('jsx.ts');
    for (const { file, tag } of defined) {
      expect(read(`${file}.ts`), `${file} declares ${tag} in the map`).toMatch(new RegExp(`interface HTMLElementTagNameMap \\{[^}]*'${tag}':`));
      expect(jsx, `${file} is in SubstratElementModules`).toContain(`typeof import('./${file}.js')`);
    }
  });

  describe('names every attribute as the property in kebab-case', () => {
    beforeAll(() => {
      (globalThis as Record<string, unknown>)['ResizeObserver'] ??= class { observe() {} disconnect() {} };
      (globalThis as Record<string, unknown>)['IntersectionObserver'] ??= class { observe() {} disconnect() {} };
    });

    for (const { file, tag } of defined) {
      it(`${tag}`, async () => {
        await ELEMENT_MODULES[`../src/${file}.ts`]!();
        const ctor = customElements.get(tag) as (CustomElementConstructor & { properties?: Record<string, unknown>; elementProperties: Map<string, { attribute?: string | boolean }> }) | undefined;
        expect(ctor, `${tag} is registered`).toBeDefined();
        const wrong: string[] = [];
        // The element's own declared properties: Lit's (`didSSR`) are not in the type.
        for (const name of Object.keys(ctor!.properties ?? {})) {
          const options = ctor!.elementProperties.get(name);
          if (!options || options.attribute === false) continue;
          const attribute = typeof options.attribute === 'string' ? options.attribute : name.toLowerCase();
          if (attribute !== kebab(name)) wrong.push(`${name} -> ${attribute}`);
        }
        expect(wrong).toEqual([]);
      });
    }
  });
});
