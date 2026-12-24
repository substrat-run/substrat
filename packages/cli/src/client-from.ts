/**
 * `substrat client --from <url> --out <file> [--check]` — the typed client a running app serves (#4395).
 *
 * `substrat client` writes the client from `spec/model.ts`, so it needs the app's source. A project
 * outside this repository has none. The app serves the file its release holds at `<api>/client.ts`,
 * behind the sign-in `<api>/openapi.json` is behind, and this reads it: one generator
 * (`renderClientFrom`, run by the platform build), one output.
 *
 * The token comes from `SUBSTRAT_APP_TOKEN`, never an argument, where a shell history would keep it.
 * It is sent only over https, or to a local address, where nothing leaves the machine.
 *
 * Exit codes follow `substrat client`: 0 = written or clean, 1 = drift (`--check`), 2 = cannot run.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { CannotRun } from './changeset.js';
import { firstDifference } from './surface.js';

export const APP_TOKEN_ENV = 'SUBSTRAT_APP_TOKEN';

export interface FetchedClientResult {
  readonly out: string;
  readonly from: string;
  readonly status: 'written' | 'unchanged' | 'clean' | 'drifted' | 'missing';
  readonly code: 0 | 1;
  readonly diff?: { readonly line: number; readonly committed: string | null; readonly emitted: string | null };
}

/** The address of the file, for the app's API as `https://host/api`, with or without the file's own name. */
export function clientUrlOf(from: string): string {
  let url: URL;
  try {
    url = new URL(from);
  } catch {
    throw new CannotRun(`--from ${JSON.stringify(from)} is not an address (expected the app's API, like https://desk.example/api).`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new CannotRun(`--from has to be an http(s) address, not ${url.protocol}`);
  url.hash = '';
  url.search = '';
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/client\.ts$/, '') + '/client.ts';
  return url.toString();
}

const isLocal = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost');

export async function fetchClient(opts: {
  readonly from: string;
  readonly out: string;
  readonly check?: boolean;
  readonly token?: string;
  readonly fetch?: typeof globalThis.fetch;
}): Promise<FetchedClientResult> {
  const url = clientUrlOf(opts.from);
  const { protocol, hostname } = new URL(url);
  if (opts.token && protocol !== 'https:' && !isLocal(hostname)) {
    throw new CannotRun(`refusing to send ${APP_TOKEN_ENV} over plain http to ${hostname}: use the https address.`);
  }
  const headers: Record<string, string> = { Accept: 'application/typescript, text/plain' };
  if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
  let res: Response;
  try {
    const init = { headers, redirect: 'error' } as const;
    res = await (opts.fetch !== undefined ? opts.fetch(url, init) : globalThis.fetch(url, init));
  } catch (e) {
    throw new CannotRun(`could not read ${url}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new CannotRun(
      `${url} answered ${res.status}: the client is behind the app's sign-in, as /api/openapi.json is.\n` +
        `  Remedy: set ${APP_TOKEN_ENV} to an access token for the app's API, for someone who may read it.`,
    );
  }
  if (res.status === 404) {
    const why = (await res.text().catch(() => '')).slice(0, 300);
    throw new CannotRun(`${url} answered 404: this app serves no client (or this address is not its API).${why ? `\n  ${why}` : ''}`);
  }
  if (!res.ok) throw new CannotRun(`${url} answered ${res.status}.`);
  const content = (await res.text()).replace(/\r\n/g, '\n');
  const base = { out: opts.out, from: url };
  const current = existsSync(opts.out) ? readFileSync(opts.out, 'utf8').replace(/\r\n/g, '\n') : undefined;
  if (opts.check) {
    if (current === undefined) return { ...base, status: 'missing', code: 1 };
    const diff = firstDifference(current, content);
    return diff ? { ...base, status: 'drifted', code: 1, diff } : { ...base, status: 'clean', code: 0 };
  }
  if (current === content) return { ...base, status: 'unchanged', code: 0 };
  mkdirSync(dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, content);
  return { ...base, status: 'written', code: 0 };
}

export function formatFetchedClient(r: FetchedClientResult): string {
  switch (r.status) {
    case 'written':
      return `✓ wrote ${r.out} (from ${r.from})`;
    case 'unchanged':
      return `✓ ${r.out} is up to date (${r.from})`;
    case 'clean':
      return `✓ ${r.out} matches what ${r.from} serves`;
    case 'missing':
      return `✗ ${r.out} does not exist\n  Run \`substrat client --from ${r.from.replace(/\/client\.ts$/, '')} --out ${r.out}\`.`;
    case 'drifted':
      return [
        `✗ ${r.out} is not what ${r.from} serves, first at line ${r.diff!.line}:`,
        `    in the file: ${r.diff!.committed ?? '(the file ends before this line)'}`,
        `    served:      ${r.diff!.emitted ?? '(the served file ends before this line)'}`,
        '  Run `substrat client --from … --out …` and commit the diff.',
      ].join('\n');
  }
}
