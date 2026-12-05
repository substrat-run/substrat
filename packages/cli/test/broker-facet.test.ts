import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { bundleBrokerFacet } from '../src/broker-facet.js';
import { CannotRun } from '../src/changeset.js';

/**
 * Track B (#3466): the broker facet, packaged from the adapter the vertical pins. The fixture vertical
 * carries its OWN adapter-cloudflare, a stand-in that writes its version into the class it makes. The
 * temp directory has nothing above it to resolve from, so a bundle built from any other copy (this
 * CLI's, the workspace's) cannot carry that mark.
 */

const write = (root: string, rel: string, body: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};
const pin = (root: string, version: string, body: string) => {
  const name = '@substrat-run/adapter-cloudflare';
  write(root, `node_modules/${name}/package.json`, JSON.stringify({ name, version, type: 'module', exports: { '.': './index.js' } }));
  write(root, `node_modules/${name}/index.js`, body);
};
const ADAPTER = `import { DurableObject } from 'cloudflare:workers';
import { createHash } from 'node:crypto';
export function definePlatformDeliveryBrokerFacet() {
  return class extends DurableObject { static pinned = 'adapter-cloudflare 7.7.7-pinned'; static of = [createHash]; };
}\n`;

/** The bare specifiers a bundled ES module still imports. */
const importsOf = (text: string) => [...text.matchAll(/(?:\bfrom|\bimport)\s*["']([^"']+)["']/g)].map((m) => m[1]).sort();

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'substrat-broker-facet-'));
  write(root, 'package.json', JSON.stringify({ name: 'acme-desk', type: 'module' }));
  pin(root, '7.7.7-pinned', ADAPTER);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('bundleBrokerFacet', () => {
  it('bundles the platform broker from the adapter the vertical pins, into one module importing only what the runtime supplies', async () => {
    const text = await bundleBrokerFacet(root);
    expect(text).toContain('adapter-cloudflare 7.7.7-pinned');
    expect(text).toMatch(/export\s*\{[^}]*\bBrokerFacet\b[^}]*\}/);
    expect(importsOf(text)).toEqual(['cloudflare:workers', 'node:crypto']);
  });

  it.each([
    ['there is no package.json', () => rmSync(join(root, 'package.json')), /no package\.json/],
    ['no adapter-cloudflare resolves from the vertical', () => rmSync(join(root, 'node_modules/@substrat-run/adapter-cloudflare'), { recursive: true }), /does not bundle[^]*adapter-cloudflare/],
    ['the pinned adapter-cloudflare predates the broker facet', () => pin(root, '0.1.0', 'export const defineScopeDO = () => null;\n'), /does not bundle[^]*definePlatformDeliveryBrokerFacet/],
  ])('refuses, naming the remedy, when %s', async (_name, arrange, message) => {
    arrange();
    const refused = bundleBrokerFacet(root);
    await expect(refused).rejects.toBeInstanceOf(CannotRun);
    await expect(refused).rejects.toThrow(message);
  });
});
