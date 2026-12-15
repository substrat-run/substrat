import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commandUsage, helpRequested } from '../src/help.js';

/**
 * #4205: `substrat push --help` pushed. Help was honoured only as the first word, so the
 * flag after a command word was ignored and the command ran with the stored credential.
 */

const USAGE = [
  'substrat — test',
  '',
  'Usage:',
  '  substrat push   [dir] [--slug <slug>]       upload a version',
  '                  [--check]                  the local gate',
  '  substrat promote <slug> --version <v>      move prod',
  '  substrat environment ls [dir]              list environments',
  '  substrat environment rm <name>             remove one',
  '',
  'Options (any command):',
  '  --cp <url>       control-plane API base',
  '',
  'Trailing prose.',
  '',
].join('\n');

describe('helpRequested', () => {
  it.each([
    [['push', '--help'], true],
    [['promote', 'todo', '-h'], true],
    [['--help'], true],
    [['push', '--', '-h'], false],
    [['push', '--slug', 'todo'], false],
  ])('%j → %s', (argv, expected) => {
    expect(helpRequested(argv)).toBe(expected);
  });
});

describe('commandUsage', () => {
  it("cuts one command's entries, continuation lines included, and the common options", () => {
    expect(commandUsage(USAGE, 'push')).toBe(
      [
        'Usage:',
        '  substrat push   [dir] [--slug <slug>]       upload a version',
        '                  [--check]                  the local gate',
        '',
        'Options (any command):',
        '  --cp <url>       control-plane API base',
        '',
      ].join('\n'),
    );
  });

  it('reads an alias as the command it spells, and every entry of a command with subcommands', () => {
    const usage = commandUsage(USAGE, 'env');
    expect(usage).toContain('substrat environment ls');
    expect(usage).toContain('substrat environment rm');
    expect(usage).not.toContain('substrat push');
  });

  it.each([undefined, '--help', 'no-such-command'])('falls back to the whole text for %s', (command) => {
    expect(commandUsage(USAGE, command)).toBe(USAGE);
  });
});

/**
 * Through the BUILT CLI, from a directory holding a pushable-looking project and a home with a
 * stored login: help must exit 0 having sent nothing. `fetch` is replaced to record every call.
 * A fresh Node costs about a second on CI, so only `push` (the observed case) runs this way.
 */
describe('substrat push --help (built CLI)', () => {
  const cli = new URL('../dist/cli.js', import.meta.url).href;
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'cli-help-'));
    mkdirSync(join(root, 'home', '.substrat'), { recursive: true });
    writeFileSync(
      join(root, 'home', '.substrat', 'config.json'),
      JSON.stringify({ controlPlaneUrl: 'https://plane.invalid/api', serviceToken: 'stored' }),
    );
    mkdirSync(join(root, 'app'));
    writeFileSync(join(root, 'app', 'package.json'), JSON.stringify({ name: 'acme', substrat: { slug: 'acme' } }));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('prints the push usage and sends nothing', () => {
    const result = spawnSync(process.execPath, ['--input-type=module'], {
      cwd: join(root, 'app'),
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, HOME: join(root, 'home'), USERPROFILE: join(root, 'home'), SUBSTRAT_CP_URL: '', SUBSTRAT_SERVICE_TOKEN: '' },
      input: `
        process.argv = [process.execPath, ${JSON.stringify(cli)}, 'push', '--help'];
        globalThis.fetch = async (input) => {
          console.log('FETCHED ' + (typeof input === 'string' ? input : input.url ?? String(input)));
          return new Response('unexpected', { status: 500 });
        };
        await import(${JSON.stringify(cli)});
      `,
    });
    expect(result.stdout).not.toContain('FETCHED');
    expect(result.stdout).toContain('substrat push');
    expect(result.stdout).not.toContain('substrat promote');
    expect(result.status).toBe(0);
  });
});
