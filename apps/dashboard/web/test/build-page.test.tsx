import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BuildPage } from '../src/views/BuildPage';

/** #2957: the page a platform build's check runs link to. */

let container: HTMLDivElement;
let root: Root;
let reads: number;
/** What each read answers in turn; the last one repeats. */
let answers: Array<Record<string, unknown> | Response>;
/** Every read after the first waits for this. */
let refreshes: Promise<void>;

const at = '2026-12-20T10:00:00.000Z';
const base = { buildId: 'build-1', slug: 'acme/helpdesk', startedAt: at, detail: null, version: null, outputHidden: false };
const checks = (output: string | null, exitCode = 1) => ({ step: "run the project's checks", startedAt: at, ms: 65_000, failed: exitCode !== 0, commands: [{ command: 'pnpm run test', exitCode, ms: 65_000, output }] });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  reads = 0;
  refreshes = Promise.resolve();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    expect(String(input)).toBe('/api/teams/team-a/builds/build-1');
    const n = reads++;
    if (n > 0) await refreshes;
    const next = answers[Math.min(n, answers.length - 1)]!;
    return next instanceof Response ? next.clone() : Response.json(next);
  }));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const open = () => act(async () => root.render(<BuildPage teamId="team-a" buildId="build-1" pollMs={5} />));

it('follows a running build to the version it was published as, then stops asking', async () => {
  answers = [
    { ...base, outcome: 'building', steps: [{ step: 'install and build', startedAt: at, ms: 0, failed: false, commands: [] }] },
    { ...base, outcome: 'built', steps: [] },
    { ...base, outcome: 'built', steps: [], version: { id: '01VERSION', admitted: true } },
  ];
  let release = () => {};
  refreshes = new Promise((r) => (release = r));
  await open();
  expect(container.textContent).toContain('at the step “install and build”');
  release();
  await act(() => vi.waitFor(() => expect(reads).toBe(3)));
  expect(container.textContent).toContain('01VERSION');
  await act(() => new Promise((r) => setTimeout(r, 30)));
  expect(reads).toBe(3);
});

it('shows a failed check open with what it printed, or says that is not shown', async () => {
  answers = [{ ...base, outcome: 'failed', detail: 'the test script failed', steps: [checks('expected 3, got 4')] }];
  await open();
  expect(container.querySelector('details')!.open).toBe(true);
  expect(container.textContent).toContain('expected 3, got 4');
  expect(container.textContent).toContain('failed, 1 min 5 s');

  answers = [{ ...base, outcome: 'failed', steps: [checks(null)], outputHidden: true }];
  await act(async () => root.render(<BuildPage key="viewer" teamId="team-a" buildId="build-1" />));
  expect(container.textContent).toContain('Output not shown.');
  expect(container.textContent).toContain('shown to people who can manage this team');
});

it('says why there is nothing to show, and asks once', async () => {
  answers = [Response.json({ type: 'about:blank', title: 'Not Found', status: 404, detail: 'This team has no such build.' }, { status: 404, headers: { 'content-type': 'application/problem+json' } })];
  await open();
  expect(container.querySelector('[role=alert]')!.textContent).toBe('This team has no such build.');
  await act(() => new Promise((r) => setTimeout(r, 30)));
  expect(reads).toBe(1);
});
