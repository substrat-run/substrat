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
    expect(rules).toContain('tcp dport { 993, 995 } ct direction original ct state established');
    expect(rules).toContain('ct count over 7 } reject');
    expect(rules).toContain('meta l4proto tcp ct count over 1100 reject'); // the bridge's 1,000 and a tenth
  });

  it('keeps a rate element until its bucket would have refilled, refreshed on each new connection', () => {
    const rules = renderFirewall([993], { perAddress: 200, newPerAddressPerMinute: 1 });
    expect(rules).toContain('timeout 12060s;'); // 200 minutes to refill, and one more
    expect(rules).toContain('update @rate4 { ip saddr limit rate over 1/minute burst 200 packets }');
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
