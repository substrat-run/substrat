import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { assertLayerRules, buildRelease as push } from '../src/push.js';

/**
 * The push gate (#955).
 *
 * Before this, every mechanical rule the platform advertises ran in exactly two places:
 * this repo's CI and the builder studio. A vertical developed anywhere else — which is
 * every real customer — was built, uploaded and admitted having been checked by nothing,
 * so R2's ambient-env ban, R5's private tables and R6's clock were advisory for the code
 * that actually reaches production. These tests are about WHERE the rules run, not about
 * what they say: boundary-lint's own suite owns the rules.
 */

/** A minimal vertical tree: a package.json and one module file. */
function vertical(module: string, pkg: Record<string, unknown> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-lint-gate-'));
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: '@acme/crm', version: '1.0.0', ...pkg }),
  );
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'module.ts'), module);
  return dir;
}

const CLEAN = `
export const operations = {
  createTicket: async (ctx: any, input: { title: string }) => {
    await ctx.sql\`INSERT INTO tickets (id, title, created_at) VALUES (\${input.title}, \${ctx.now()})\`;
  },
};
`;

/** R2 (a node builtin in module code) and R6 (the wall clock) — two rules, one file. */
const DIRTY = `
import { readFileSync } from 'node:fs';
export const operations = {
  createTicket: async (ctx: any) => {
    const at = new Date();
    await ctx.sql\`INSERT INTO tickets (id, created_at) VALUES ('x', \${at.toISOString()})\`;
    return readFileSync('/etc/hosts', 'utf8');
  },
};
`;

const logs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  logs.length = 0;
});
function captureLog(): void {
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  });
}

describe('assertLayerRules — the layer rules, run on the way out', () => {
  it('passes a clean vertical and says what it checked', () => {
    captureLog();
    expect(() => assertLayerRules(vertical(CLEAN))).not.toThrow();
    expect(logs.join('\n')).toContain('all layer rules hold');
  });

  it('refuses a vertical whose module code breaks them, naming file, line and rule', () => {
    captureLog();
    let message = '';
    try {
      assertLayerRules(vertical(DIRTY));
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).toContain('layer-rule violation');
    expect(message).toContain('src/module.ts');
    expect(message).toContain('R2');
    expect(message).toContain('R6');
    // The refusal has to teach the way past it, or the next person deletes the gate.
    expect(message).toContain('--skip-lint');
  });

  it('--skip-lint pushes ungated, and SAYS the push was ungated', () => {
    captureLog();
    expect(() => assertLayerRules(vertical(DIRTY), true)).not.toThrow();
    expect(logs.join('\n')).toContain('ungated');
  });

  /**
   * boundary-lint's own CLI exits 2 here, and is right to — invoked directly and unable to
   * find the tree it was told to check, it has failed at its job. A push has not: the
   * layout may simply not be one auto-detection knows, and refusing would make `substrat
   * push` unusable for a project whose only fault is an unusual directory. It has to be
   * VISIBLE, though — a silent pass is what makes a linter worth less than none.
   */
  it('notes rather than refuses when there is no module code to check', () => {
    captureLog();
    const dir = mkdtempSync(join(tmpdir(), 'substrat-lint-gate-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@acme/empty' }));
    expect(() => assertLayerRules(dir)).not.toThrow();
    expect(logs.join('\n')).toContain('no module code');
  });

  it('notes when engines are declared but unresolvable — R5 checked nothing', () => {
    captureLog();
    const dir = vertical(CLEAN, { dependencies: { '@substrat-run/engine-workorder': '^0.1.0' } });
    expect(() => assertLayerRules(dir)).not.toThrow();
    expect(logs.join('\n')).toContain('R5');
  });
});

describe('platform release assembly runs the gate before building', () => {
  it('rejects a violating tree without building or uploading', async () => {
    captureLog();
    // No wrangler is spawned and no fetch is made: the refusal lands first, which is the
    // point — a violation costs a second, not a whole build the platform would refuse.
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(
      push({
        dir: vertical(DIRTY, { substrat: { runtimeNeeds: { entry: 'src/worker.ts' } } }),
        slug: 'crm',
        version: '1.0.0',
        controlPlaneUrl: 'http://cp',
        authHeader: {},
      }),
    ).rejects.toThrow(/layer-rule violation/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('the receipt — a handoff, deliberately not a cache', () => {
  /**
   * The CLI gates before the version lookup AND inside `push()`. Both are wanted — one so a
   * violating tree never spends a network call first, one so the gate belongs to the push
   * rather than to argument handling — and the receipt is what stops that being two scans.
   *
   * What it must NOT become is a memo of "this directory is clean": nothing here is
   * remembered between calls, so a tree that changes after a passing check is checked again
   * and refused. The alternative — a process-wide set of clean roots — would upload
   * unchecked code the moment anything edited a file between two pushes, and the platform
   * does not lint the bundle it receives.
   */
  it('re-checks a tree that changed after it passed', () => {
    captureLog();
    const dir = vertical(CLEAN);
    expect(() => assertLayerRules(dir)).not.toThrow();
    writeFileSync(join(dir, 'src', 'module.ts'), DIRTY);
    expect(() => assertLayerRules(dir)).toThrow(/layer-rule violation/);
  });

  it('honours a receipt for this directory, and only for this one', async () => {
    captureLog();
    const dir = vertical(DIRTY);
    const opts = { slug: 'crm', version: '1.0.0', controlPlaneUrl: 'http://cp', authHeader: {} };

    // Honoured: the push walks past the gate and dies on the NEXT thing a tree with no
    // runtimeNeeds and no wrangler.jsonc hits. (Nothing is built — that refusal is first.)
    await expect(push({ ...opts, dir, linted: { root: resolve(dir), gate: 'passed' } })).rejects.toThrow(
      /nothing to build/,
    );

    // A receipt for another directory is not this directory's, so the rules run.
    await expect(
      push({ ...opts, dir, linted: { root: join(resolve(dir), 'elsewhere'), gate: 'passed' } }),
    ).rejects.toThrow(/layer-rule violation/);
  });

  /**
   * A `--skip-lint` receipt records that nothing was checked. Without that field it would
   * launder the bypass: handed to a `push()` that did not itself ask to skip, it would stand
   * in for a check that never ran — and quietly, since the ungated notice is printed by the
   * run it replaced.
   */
  it('refuses to let a --skip-lint receipt stand in for a check', async () => {
    captureLog();
    const dir = vertical(DIRTY);
    const receipt = assertLayerRules(dir, true);
    expect(receipt.gate).toBe('skipped');
    await expect(
      push({
        dir, slug: 'crm', version: '1.0.0', controlPlaneUrl: 'http://cp', authHeader: {},
        linted: receipt,
      }),
    ).rejects.toThrow(/layer-rule violation/);
  });
});

/**
 * The receipt's verdict is a wire fact, not only a local one (#955). The platform never
 * receives the source this push was linted against — it gets a built bundle — so the only
 * record that a version was gated, skipped, or had nothing to check is the receipt the CLI
 * sends beside the manifest as `origin.gate`. Absent = ungated (a pre-receipt CLI, or a
 * caller that skipped the CLI entirely), which is exactly how the platform should read it.
 */
describe('the receipt rides the push as origin.gate', () => {
  it('says what the gate found: passed, none, or skipped', () => {
    captureLog();
    expect(assertLayerRules(vertical(CLEAN)).gate).toBe('passed');
    expect(assertLayerRules(vertical(DIRTY), true).gate).toBe('skipped');
    const empty = mkdtempSync(join(tmpdir(), 'substrat-lint-gate-'));
    writeFileSync(join(empty, 'package.json'), JSON.stringify({ name: '@acme/empty' }));
    expect(assertLayerRules(empty).gate).toBe('none');
  });

  /**
   * The join, pinned in source the way cli.ts's flags are below: `push()` must send the
   * verdict of the receipt IT honoured — the one variable — never a fresh constant, or the
   * skip path would upload `passed` while the terminal said "ungated".
   */
  it('push() sends the honoured receipt, not a restatement', () => {
    const src = readFileSync(new URL('../src/push.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/\.\.\.pushOrigin\(\), gate: linted\.gate/);
  });
});

/**
 * The same join the `usesModels` test in push.test.ts pins, for the same reason: a flag
 * typed on the options, honoured by `push()`, and never read from argv is a flag that does
 * nothing. Both push call sites in cli.ts are real pushes of real code.
 */
describe('cli.ts — the gate runs before anything can fail on the network', () => {
  const src = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');

  it('reads --skip-lint from argv at push and at preview create', () => {
    const sites = src.match(/^\s*skipLint: argv\.includes\('--skip-lint'\),$/gm) ?? [];
    expect(sites.length).toBe(2);
  });

  /**
   * A push with no --version asks the registry for the latest before it builds. Gating only
   * inside `push()` left that round-trip AHEAD of the local check, so a violating tree on a
   * flaky network reported a connection failure where it should have reported the rule it
   * broke — the diagnostic replaced by the least useful error in the program.
   */
  it('gates before the registry round-trip in both commands', () => {
    for (const [command, lookup] of [
      ['cmdPush', 'nextVersion('],
      ['cmdPreview', 'previewVersion('],
    ] as const) {
      const body = src.slice(src.indexOf(`async function ${command}(`));
      const gate = body.indexOf('assertLayerRules(');
      const round = body.indexOf(lookup);
      expect(gate).toBeGreaterThan(-1);
      expect(round).toBeGreaterThan(-1);
      expect(gate).toBeLessThan(round);
    }
  });
});

describe('R10 at push — empty dashboard logs are a warning, not a refusal (#1746)', () => {
  const withWorker = (worker: string) => {
    const dir = vertical(CLEAN, { substrat: { slug: 'acme/crm' } });
    writeFileSync(join(dir, 'src', 'worker.ts'), worker);
    return dir;
  };

  it('warns about a worker that never mounts invocationLog, and still lets the push through', () => {
    const said: string[] = [];
    const dir = withWorker("const app = new Hono();\napp.get('/health', h);\n");
    expect(() => assertLayerRules(dir, false, (m) => said.push(m))).not.toThrow();
    expect(said.join('\n')).toMatch(/dashboard logs will be empty/);
    expect(said.join('\n')).toMatch(/src\/worker\.ts: R10/);
  });

  it('says nothing about a worker that mounts it first', () => {
    const said: string[] = [];
    const dir = withWorker(
      "const app = new Hono();\napp.use('*', invocationLog<Env>({ routerSecret: (env) => env.ROUTER_SECRET }));\napp.get('/x', h);\n",
    );
    assertLayerRules(dir, false, (m) => said.push(m));
    expect(said.join('\n')).not.toMatch(/R10/);
  });

  it('still refuses the other rules, with the R10 warning beside them', () => {
    const said: string[] = [];
    const dir = vertical(DIRTY, { substrat: { slug: 'acme/crm' } });
    writeFileSync(join(dir, 'src', 'worker.ts'), "const app = new Hono();\napp.get('/health', h);\n");
    expect(() => assertLayerRules(dir, false, (m) => said.push(m))).toThrow(/cannot be pushed/);
    expect(said.join('\n')).toMatch(/dashboard logs will be empty/);
  });
});

describe('R14 at push — a hand-written API call (D-95)', () => {
  const withPage = (pkg: Record<string, unknown>) => {
    const dir = vertical(CLEAN, pkg);
    mkdirSync(join(dir, 'app', 'src'), { recursive: true });
    writeFileSync(join(dir, 'app', 'src', 'main.ts'), "await fetch('/api/tickets');\n");
    return dir;
  };

  it('warns and pushes where no client is declared, and refuses where one is', () => {
    const said: string[] = [];
    expect(() => assertLayerRules(withPage({}), false, (m) => said.push(m))).not.toThrow();
    expect(said.join('\n')).toMatch(/1 layer-rule warning[^]*app\/src\/main\.ts:1: R14 \(warning\)/);
    const client = { model: 'spec/model.ts', operations: 'ops', out: 'app/src/api.generated.ts', name: 'Crm' };
    expect(() => assertLayerRules(withPage({ substrat: { client } }), false, () => {})).toThrow(/cannot be pushed[^]*app\/src\/main\.ts:1: R14 a hand-written call/);
  });
});
