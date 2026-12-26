/**
 * What `scripts/config.ts` writes for a node: the admin socket stays on loopback, every file is
 * readable by root and the bridge's group only, the firewall rules follow the listeners, and a
 * node key is made for the bridge alone.
 */
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { configProblems, type BridgeConfig } from '../src/config.js';
import { generateNodeKey, renderFirewall, writeBridge, type BridgeFiles } from '../scripts/config.js';

const dir = mkdtempSync(join(tmpdir(), 'tcp-bridge-config-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function files(admin: string): BridgeFiles {
  const pem = join(dir, 'x.pem');
  writeFileSync(pem, 'not a real pem', { mode: 0o644 });
  return {
    tcp: ['10.0.0.1:993'],
    admin,
    certPath: pem,
    keyPath: pem,
    signingJwk: JSON.stringify(generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' })),
    config: { node: 'n', keyId: 'k', listeners: {}, allowedTargetHosts: [] },
  };
}

describe('a node directory', () => {
  it.each(['0.0.0.0:19994', '10.0.0.1:19994', '[::]:19994', '*:19994', 'localhost:19994'])(
    'refuses an admin socket on %s, which would put an unauthenticated /drain off the node',
    (admin) => {
      expect(() => writeBridge(join(dir, 'refused'), files(admin))).toThrow(/admin/);
    },
  );

  it('writes every file 0640 inside a 0750 directory, whatever mode its source had', () => {
    const out = join(dir, 'node');
    writeBridge(out, files('127.0.0.1:19994'));
    expect(statSync(out).mode & 0o777).toBe(0o750);
    for (const f of ['bridge.js', 'cert.pem', 'key.pem', 'signing.jwk', 'config.json', 'config.capnp', 'tcp-bridge.nft'])
      expect([f, statSync(join(out, f)).mode & 0o777]).toEqual([f, 0o640]);
    expect(() => writeBridge(join(dir, 'v6'), files('[::1]:19994'))).not.toThrow();
  });

  it('writes the firewall rules for exactly its listener ports and limits', () => {
    const out = join(dir, 'fw');
    const f = files('127.0.0.1:19994');
    writeBridge(out, { ...f, tcp: ['10.0.0.1:993', '[2001:db8::1]:995'], config: { ...f.config, limits: { perAddress: 7 } } });
    const rules = readFileSync(join(out, 'tcp-bridge.nft'), 'utf8');
    expect(rules).toContain('fib daddr type local tcp dport { 993, 995 } tcp flags & (fin | syn | rst | ack) == syn notrack');
    expect(rules).toContain('fib saddr type local tcp sport { 993, 995 } tcp flags & (fin | syn | rst | ack) == syn | ack notrack');
    expect(rules).toContain('set conn4 { type ipv4_addr; size 500000; flags dynamic; }'); // ten times the bridge's 50,000
    expect(rules).toContain('tcp dport { 993, 995 } ct state new jump handshake_completed');
    expect(rules).toContain('ct count over 7 } reject');
    expect(rules).toContain('meta l4proto tcp ct count over 1100 reject'); // the bridge's 1,000 and a tenth
  });

  it('makes a node key the app can verify and nobody but its owner can read', () => {
    const { publicEntry } = generateNodeKey(join(dir, 'signing.jwk'), 'node-a');
    expect(statSync(join(dir, 'signing.jwk')).mode & 0o777).toBe(0o600);
    const priv = JSON.parse(readFileSync(join(dir, 'signing.jwk'), 'utf8')) as JsonWebKey;
    expect(priv).toMatchObject({ kty: 'OKP', crv: 'Ed25519', d: expect.any(String) });
    expect(publicEntry).toEqual({ keyId: 'node-a', jwk: { kty: 'OKP', crv: 'Ed25519', x: priv.x } });
  });
});

describe('the trial backend', () => {
  // It answered the node trial from a TEST worker, now deleted. Nothing pins which account a
  // deploy lands in, so the package carries no way to deploy it again: tests run it on workerd.
  it('has no deploy path onto Cloudflare', () => {
    const root = join(import.meta.dirname, '..');
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(Object.values(pkg.scripts).filter((s) => /wrangler|deploy/.test(s))).toEqual([]);
    expect(pkg.devDependencies).not.toHaveProperty('wrangler');
    for (const f of ['wrangler.jsonc', 'wrangler.json', 'wrangler.toml'])
      expect(existsSync(join(root, 'trial-backend', f)), f).toBe(false);
  });
});

describe('a configuration out of range is refused, never read as no limit', () => {
  const base: BridgeConfig = { node: 'n', keyId: 'k', listeners: { '993': { name: 'imap', target: 'https://app.example/' } }, allowedTargetHosts: [] };
  const withListener = (v: unknown): BridgeConfig => ({ ...base, listeners: { '993': { name: 'imap', target: 'https://app.example/', signInSignal: v as 'none' } } });
  const withLimit = (k: string, v: unknown): BridgeConfig => ({ ...base, limits: { [k]: v } as BridgeConfig['limits'] });

  it('accepts the defaults and the two settings', () => {
    expect(configProblems(base)).toEqual([]);
    expect(configProblems(withListener('required'))).toEqual([]);
    expect(configProblems(withListener('none'))).toEqual([]);
    expect(configProblems(withLimit('preAuthShare', 1))).toEqual([]);
  });

  it('refuses a band that is not a band: below must be under above', () => {
    expect(configProblems(withLimit('pressureBelow', 0.6))).toEqual([expect.stringContaining('pressureBelow')]); // 0.6 against the default 0.5
    expect(configProblems({ ...base, limits: { pressureAbove: 0.4, pressureBelow: 0.4 } })).toHaveLength(1);
  });

  it.each([['Required'], ['off'], [''], [true], [0], [null]])('refuses signInSignal %j', (v) => {
    expect(configProblems(withListener(v))).toEqual([expect.stringContaining('signInSignal')]);
    expect(() => writeBridge(join(dir, 'x'), { ...files('127.0.0.1:19995'), config: withListener(v) })).toThrow(/signInSignal/);
  });

  it.each([
    ['preAuthShare', 0], ['preAuthShare', -0.1], ['preAuthShare', 1.5], ['preAuthShare', NaN], ['preAuthShare', Infinity], ['preAuthShare', '0.25'], ['preAuthShare', null],
    ['preAuthGroupShare', 0], ['preAuthGroupShare', 2], ['preAuthGroupShare', NaN],
    ['perPrefix', 0], ['perPrefix', 1.5], ['perPrefix', -1], ['perPrefix', '800'],
    ['newPerPrefixPerMinute', 0], ['newPerPrefixPerMinute', NaN],
    ['bufferBudget', 0], ['bufferBudget', Infinity], ['bufferBudget', 1.5],
    ['pressureBurst', 0], ['pressureGiveBackMs', 0], ['pressureBurst', 2.5], ['pressureBurst', NaN], ['pressureMinGroups', 0], ['pressureMinGroups', '5'],
    ['pressureAbove', 0], ['pressureAbove', 1.1], ['pressureBelow', -1], ['pressureBelow', NaN],
  ])('refuses %s = %j', (k, v) => {
    expect(configProblems(withLimit(k as string, v))).toEqual(expect.arrayContaining([expect.stringContaining(`limits.${k}`)]));
    expect(() => writeBridge(join(dir, 'y'), { ...files('127.0.0.1:19996'), config: withLimit(k as string, v) })).toThrow(/refused/);
  });
});
