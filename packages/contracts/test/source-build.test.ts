import { describe, expect, it } from 'vitest';
import { RELEASE_BYTES_MAX, RELEASE_BYTES_WARN, checkRunExternalId, deployClientHeader, deployClientOf, inlineSourceBytes, parseCheckRunExternalId, sourceBuildRequest, sourceBuildResult, sourceSnapshot } from '../src/source-build.js';

const file = (path: string) => ({ path, base64: 'e30=' });
describe('source trust boundary', () => {
  it.each(['../escape', '/absolute', 'a/../../escape', '.git/config', 'a/.GIT/config', 'a\\escape', '.env.production', '.dev.vars', '.npmrc', 'secrets/token'])('refuses %s', (path) => {
    expect(sourceSnapshot.safeParse({ files: [file('package.json'), file(path)] }).success).toBe(false);
  });
  it('refuses duplicates and a file occupying a directory path', () => {
    for (const files of [[file('package.json'), file('PACKAGE.json')], [file('package.json'), file('src'), file('src/app.ts')]]) {
      expect(sourceSnapshot.safeParse({ files }).success).toBe(false);
    }
  });
  it('requires the selected build directory and exactly one immutable source input', () => {
    const snapshot = { files: [file('package.json')] };
    expect(sourceSnapshot.safeParse({ ...snapshot, directory: 'missing' }).success).toBe(false);
    expect(sourceBuildRequest.safeParse({ version: '1.0.0' }).success).toBe(false);
    expect(sourceBuildRequest.safeParse({ version: '1.0.0', snapshot, revision: 'a'.repeat(40) }).success).toBe(false);
    expect(sourceBuildRequest.safeParse({ version: '1.0.0', revision: 'main' }).success).toBe(false);
    expect(sourceBuildRequest.safeParse({ version: '1.0.0', snapshot, manifest: {} }).success).toBe(false);
    expect(sourceBuildRequest.safeParse({ version: '1.0.0', snapshot }).success).toBe(true);
  });
});

describe('a held file (#4196)', () => {
  const held = (path: string, sha256 = 'a'.repeat(64)) => ({ path, sha256 });
  it('names its content by SHA-256 instead of carrying it, and never both or neither', () => {
    expect(sourceSnapshot.safeParse({ files: [file('package.json'), held('packages/kernel/src/index.ts')] }).success).toBe(true);
    for (const bad of [{ path: 'a.ts' }, { path: 'a.ts', base64: 'e30=', sha256: 'a'.repeat(64) }, held('a.ts', 'A'.repeat(64)), held('a.ts', 'a'.repeat(63))]) {
      expect(sourceSnapshot.safeParse({ files: [file('package.json'), bad] }).success).toBe(false);
    }
  });
  it('counts no bytes against the upload cap', () => {
    expect(inlineSourceBytes([file('package.json'), held('b.ts')])).toBe(4);
  });
});

describe('a check run\'s external id', () => {
  it('reads back the build and stage the builder wrote, and nothing it did not', () => {
    expect(parseCheckRunExternalId(checkRunExternalId('01JBUILD', 'test'))).toEqual({ buildId: '01JBUILD', stage: 'test' });
    expect(parseCheckRunExternalId(checkRunExternalId('a:b', 'build'))).toEqual({ buildId: 'a:b', stage: 'build' });
    for (const id of ['', 'build', ':test', 'build-1:lint', 'build-1:']) expect(parseCheckRunExternalId(id)).toBeNull();
  });
});

describe('a deploy client\'s name (D-66)', () => {
  it('reads what a CLI and the studio send, and labels anything else without trusting it', () => {
    expect(deployClientOf(deployClientHeader('cli', '0.42.1-beta.2'))).toEqual({ client: 'cli', version: '0.42.1-beta.2' });
    expect(deployClientOf(deployClientHeader('studio'))).toEqual({ client: 'studio', version: null });
    expect(deployClientOf('cli')).toEqual({ client: 'cli', version: null });
    expect(deployClientOf('studio/1.0')).toEqual({ client: 'studio', version: null });
    // A released CLI sends nothing; any other value is kept out of the line as one word.
    expect(deployClientOf(undefined)).toEqual({ client: 'unnamed', version: null });
    expect(deployClientOf(' ')).toEqual({ client: 'unnamed', version: null });
    for (const v of ['curl/8', 'cli/1 0', `cli/${'1'.repeat(65)}`]) {
      expect(deployClientOf(v), v).toEqual({ client: 'unrecognised', version: null });
    }
  });
});

describe('a build result\'s release size (#2931)', () => {
  const base = { projectId: 'p', revision: 'a'.repeat(40), dataLoss: { status: 'passed', authored: 0 } };
  it('carries the measured bytes, and reads a value that is no size as none rather than refusing the release', () => {
    expect(sourceBuildResult.parse({ ...base, releaseBytes: 18_000_000 }).releaseBytes).toBe(18_000_000);
    expect(sourceBuildResult.parse(base).releaseBytes).toBeUndefined();
    expect(sourceBuildResult.parse({ ...base, releaseBytes: -1 }).releaseBytes).toBeUndefined();
    expect(sourceBuildResult.parse({ ...base, releaseBytes: 'big' }).releaseBytes).toBeUndefined();
  });
  it('warns at half of what the builder accepts', () => {
    expect(RELEASE_BYTES_WARN).toBe(RELEASE_BYTES_MAX / 2);
  });
});
