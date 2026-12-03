import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { bundleScopeFacet } from '../src/scope-facet.js';
import { CannotRun } from '../src/changeset.js';

/**
 * Track B (#3466): the facet a supervised entry loads, packaged from the versions the vertical pins.
 * The fixture vertical carries its OWN model-emit and adapter-cloudflare in its node_modules, each
 * a stand-in that writes its version into what it produces. The temp directory has nothing above it
 * to resolve from, so a bundle built from any other copy (this CLI's, the workspace's) cannot carry
 * those marks.
 */

const write = (root: string, rel: string, body: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};
const pin = (root: string, name: string, version: string, body: string) => {
  write(root, `node_modules/${name}/package.json`, JSON.stringify({ name, version, type: 'module', exports: { '.': './index.js' } }));
  write(root, `node_modules/${name}/index.js`, body);
};

/** renderScopeFacet's shape (model-emit's own is pinned by its emit-entry suite), marked with its version. */
const EMITTER = `export function renderScopeFacet({ name, provision }) {
  return "// " + name + "'s scope facet, rendered by model-emit 9.9.9-pinned\\n" +
    "import { defineScopeFacet } from '@substrat-run/adapter-cloudflare';\\n" +
    "import { MODULES, permissions } from " + JSON.stringify(provision) + ";\\n" +
    "export const ScopeFacet = defineScopeFacet(MODULES, { rendered: 'model-emit 9.9.9-pinned' }, { permissions });\\n";
}\n`;
const ADAPTER = `import { DurableObject } from 'cloudflare:workers';
import { createHash } from 'node:crypto';
export function defineScopeFacet(modules, options, host) {
  return class extends DurableObject { static pinned = 'adapter-cloudflare 7.7.7-pinned'; static of = [modules, options, host, createHash]; };
}\n`;

/** The bare specifiers a bundled ES module still imports. */
const importsOf = (text: string) => [...text.matchAll(/(?:\bfrom|\bimport)\s*["']([^"']+)["']/g)].map((m) => m[1]).sort();

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'substrat-scope-facet-'));
  write(root, 'package.json', JSON.stringify({ name: 'acme-desk', type: 'module', substrat: { name: 'Acme Desk', slug: 'acme-desk', permissions: 'src/provision.ts' } }));
  // The provision module imports one of the vertical's own files (by its .js name) and a package
  // only the vertical depends on: both are inlined, since a loaded facet resolves nothing.
  write(root, 'src/provision.ts', `import { deskModule } from './desk.js';
import { tag } from 'acme-lib';
export const MODULES = [deskModule];
export const permissions = { modules: MODULES, tag };\n`);
  write(root, 'src/desk.ts', `export const deskModule = { manifest: { id: 'desk-module-from-the-vertical' } };\n`);
  pin(root, 'acme-lib', '1.0.0', `export const tag = 'acme-lib-from-the-vertical';\n`);
  pin(root, '@substrat-run/model-emit', '9.9.9-pinned', EMITTER);
  pin(root, '@substrat-run/adapter-cloudflare', '7.7.7-pinned', ADAPTER);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('bundleScopeFacet', () => {
  it('bundles the facet from the copies the vertical pins, into one module importing only what the runtime supplies', async () => {
    const text = await bundleScopeFacet(root);
    expect(text).toContain('model-emit 9.9.9-pinned');
    expect(text).toContain('adapter-cloudflare 7.7.7-pinned');
    expect(text).toContain('desk-module-from-the-vertical');
    expect(text).toContain('acme-lib-from-the-vertical');
    expect(text).toMatch(/export\s*\{[^}]*\bas ScopeFacet\b[^}]*\}|export\s*\{[^}]*\bScopeFacet\b[^}]*\}/);
    // No package and no relative module is left for the loader to resolve: only the runtime's own.
    expect(importsOf(text)).toEqual(['cloudflare:workers', 'node:crypto']);
  });

  it.each([
    ['no provision module is declared', () => write(root, 'package.json', JSON.stringify({ name: 'acme-desk', substrat: {} })), /declares none/],
    ['no model-emit resolves from the vertical', () => rmSync(join(root, 'node_modules/@substrat-run/model-emit'), { recursive: true }), /add it as a devDependency/],
    ['the pinned model-emit predates renderScopeFacet', () => pin(root, '@substrat-run/model-emit', '0.1.0', 'export const renderEntry = () => "";\n'), /model-emit 0\.1\.0 has no renderScopeFacet/],
    ['no adapter-cloudflare resolves from the vertical', () => rmSync(join(root, 'node_modules/@substrat-run/adapter-cloudflare'), { recursive: true }), /does not bundle[^]*adapter-cloudflare/],
    ['the pinned adapter-cloudflare predates defineScopeFacet', () => pin(root, '@substrat-run/adapter-cloudflare', '0.1.0', 'export const defineScopeDO = () => null;\n'), /does not bundle[^]*defineScopeFacet/],
  ])('refuses, naming the remedy, when %s', async (_name, arrange, message) => {
    arrange();
    const refused = bundleScopeFacet(root);
    await expect(refused).rejects.toBeInstanceOf(CannotRun);
    await expect(refused).rejects.toThrow(message);
  });
});
