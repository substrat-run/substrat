/**
 * #3464: the SecretBox canary's decisions, against an in-memory directory the test controls. The
 * same rules through each adapter's real directory, for both writers, are `secret-box-canary-suite.ts`.
 */
import { describe, expect, it } from 'vitest';
import { guardSecretBox, secretBoxCanaryPreflight, type SecretBoxCanaryRecords } from '../src/secret-box-canary.js';
import { webCryptoSecretBox, type SealedSecret, type SecretBox } from '../src/secret-box.js';

const right = webCryptoSecretBox('k1', new Uint8Array(32).fill(1));
const wrong = webCryptoSecretBox('k1', new Uint8Array(32).fill(2));

function directory(opts: { oldest?: SealedSecret; beforeInsert?: () => Promise<void> } = {}) {
  let canary: SealedSecret | undefined;
  const calls = { read: 0, oldest: 0, insert: 0 };
  const records: SecretBoxCanaryRecords & { fail?: boolean } = {
    read: () => {
      calls.read += 1;
      if (records.fail) throw new Error('the directory is unreachable');
      return canary;
    },
    insert: async (row) => {
      calls.insert += 1;
      await opts.beforeInsert?.();
      canary ??= { keyId: row.keyId, ciphertext: row.ciphertext };
    },
    oldestWrapped: () => {
      calls.oldest += 1;
      return opts.oldest;
    },
  };
  return { records, calls, seeded: () => canary };
}
const refused = { name: 'SecretBoxUnconfiguredError' };

describe('guardSecretBox (#3464)', () => {
  it('off is the box itself', () => {
    expect(guardSecretBox(right, directory().records, 'off')).toBe(right);
  });

  it('seeds an empty directory, then refuses another key, which seals nothing', async () => {
    for (const mode of ['fresh-only', 'adopt-oldest'] as const) {
      const dir = directory();
      await guardSecretBox(right, dir.records, mode).seal('first');
      expect(dir.seeded()).toBeDefined();
      await expect(guardSecretBox(wrong, dir.records, mode).seal('x')).rejects.toMatchObject(refused);
    }
  });

  it('on a directory with sealed secrets and no canary: fresh-only refuses, adopt-oldest seeds only by a key that opens the oldest', async () => {
    const oldest = await right.seal('a credential');
    const fresh = directory({ oldest });
    await expect(guardSecretBox(right, fresh.records, 'fresh-only').seal('x')).rejects.toMatchObject(refused);
    expect(fresh.seeded()).toBeUndefined();

    const adopt = directory({ oldest });
    await expect(guardSecretBox(wrong, adopt.records, 'adopt-oldest').seal('x')).rejects.toMatchObject(refused);
    expect(adopt.seeded()).toBeUndefined();
    const sealed = await guardSecretBox(right, adopt.records, 'adopt-oldest').seal('x');
    expect(await right.open(sealed)).toBe('x');
    expect(adopt.seeded()).toBeDefined();
  });

  it('a host that loses the seeding race to another key refuses', async () => {
    let otherSeeds!: () => Promise<void>;
    const dir = directory({ beforeInsert: () => otherSeeds() });
    // The other key's host seeds between this host's read and its insert.
    otherSeeds = async () => {
      otherSeeds = async () => {};
      await guardSecretBox(wrong, dir.records, 'fresh-only').seal('theirs');
    };
    await expect(guardSecretBox(right, dir.records, 'fresh-only').seal('mine')).rejects.toMatchObject(refused);
  });

  it('proves once per instance, remembers a refusal, and asks again after a failed read', async () => {
    const dir = directory();
    const box: SecretBox = guardSecretBox(right, dir.records, 'fresh-only');
    await Promise.all([box.seal('a'), box.seal('b')]);
    await box.seal('c');
    expect(dir.calls.read).toBe(2); // the read before seeding, and the read back

    const wrongBox = guardSecretBox(wrong, dir.records, 'fresh-only');
    await expect(wrongBox.seal('x')).rejects.toMatchObject(refused);
    await expect(wrongBox.seal('x')).rejects.toMatchObject(refused);
    expect(dir.calls.read).toBe(3);

    dir.records.fail = true;
    const later = guardSecretBox(right, dir.records, 'fresh-only');
    await expect(later.seal('x')).rejects.toThrow('unreachable');
    dir.records.fail = false;
    expect(await right.open(await later.seal('y'))).toBe('y');
  });

  it('the preflight answers what the guard would decide, per mode, and writes nothing', async () => {
    const dir = directory({ oldest: await right.seal('a credential') });
    expect(await secretBoxCanaryPreflight(right, dir.records)).toEqual({
      canary: 'absent',
      oldestSealedSecret: 'opens',
      wouldSeal: { 'fresh-only': expect.stringMatching(/fresh-only/), 'adopt-oldest': true },
    });
    expect(await secretBoxCanaryPreflight(wrong, dir.records)).toEqual({
      canary: 'absent',
      oldestSealedSecret: 'does-not-open',
      wouldSeal: { 'fresh-only': expect.stringMatching(/fresh-only/), 'adopt-oldest': expect.stringMatching(/oldest/) },
    });
    expect(dir.calls.insert).toBe(0);

    // Seeded by the guard: the canary decides, and the oldest secret is not read.
    await guardSecretBox(right, dir.records, 'adopt-oldest').seal('x');
    const oldestReads = dir.calls.oldest;
    expect(await secretBoxCanaryPreflight(right, dir.records)).toEqual({
      canary: 'opens',
      oldestSealedSecret: 'not-read',
      wouldSeal: { 'fresh-only': true, 'adopt-oldest': true },
    });
    expect(await secretBoxCanaryPreflight(wrong, dir.records)).toEqual({
      canary: 'does-not-open',
      oldestSealedSecret: 'not-read',
      wouldSeal: { 'fresh-only': expect.stringMatching(/canary/), 'adopt-oldest': expect.stringMatching(/canary/) },
    });
    expect(dir.calls.oldest).toBe(oldestReads);
  });
});
