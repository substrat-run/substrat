/**
 * Look at Notes running INSIDE Todo (D-84), in local workerd: `pnpm --filter @substrat-run/demo-todo dev:plugin-inside`,
 * then http://localhost:8898. Its two ports are its own, so it runs beside `pnpm todo-demo dev`. Built output: run
 * `pnpm build` first.
 *
 * It starts the dev issuer and the worker of `plugin-inside-worker.ts`, and does what the platform does: opens Todo's
 * home scope, says where people sign in, and installs Notes. Ada may use Notes and Björn may not, until she says so.
 * The data is in a new temporary directory each time.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ulid } from '@substrat-run/kernel';
import { NOTEPAD_CONTRACT } from '../spec/model.js';
import { todoWithNotesInside } from './plugin-inside-worker.js';

const todo = join(dirname(fileURLToPath(import.meta.url)), '..');
const [issuer, app] = ['http://localhost:8897', 'http://localhost:8898'];
const [clientId, secret] = ['todo-with-notes', 'local-only'];
/** The entry's own node for a request no router asserted (`DEV_NODE`), which `ALLOW_DEV_NODE` opens. */
const home = { tenantId: '01JZ00000000000000000DEV01', scopeId: '01JZ00000000000000000DEV02' };

const children: ChildProcess[] = [];
const stop = (code: number): never => {
  for (const child of children) child.kill();
  process.exit(code);
};
process.on('SIGINT', () => stop(0)).on('SIGTERM', () => stop(0));
function start(command: string, args: string[]): void {
  const child = spawn(join(todo, 'node_modules/.bin', command), args, { cwd: todo, stdio: 'inherit' });
  child.on('exit', (code) => stop(code ?? 1));
  children.push(child);
}

async function call(path: string, init: { body?: object; token?: string } = {}): Promise<{ [key: string]: unknown }> {
  const res = await fetch(`${app}${path}`, {
    method: init.body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(init.token ? { authorization: `Bearer ${init.token}` } : { 'x-substrat-platform': secret }) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  if (!res.ok) throw new Error(`${path} answered ${res.status}: ${await res.text()}`);
  return (await res.json()) as { [key: string]: unknown };
}
async function up(url: string): Promise<void> {
  for (let n = 0; n < 240; n++) {
    if (await fetch(url).then(() => true, () => false)) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${url} did not answer`);
}
async function tokenOf(sub: string): Promise<string> {
  const res = await fetch(`${issuer}/dev/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sub, audience: clientId }) });
  return ((await res.json()) as { id_token: string }).id_token;
}

for (const url of [issuer, app]) {
  if (await fetch(url).then(() => true, () => false)) throw new Error(`${url} is taken: stop what runs there first`);
}
const config = await todoWithNotesInside('plugin-inside-dev', () => ({
  assets: { directory: join(todo, 'app/dist'), not_found_handling: 'single-page-application', run_worker_first: ['/api/*', '/internal/*'] },
  vars: { PLATFORM_SECRET: secret, ALLOW_DEV_NODE: 'true' },
}));
start('tsx', ['../../packages/dev-issuer/src/cli.ts', '--personas', 'src/personas.ts', '--port', '8897']);
start('wrangler', ['dev', '--config', config, '--port', '8898', '--persist-to', mkdtempSync(join(tmpdir(), 'todo-with-notes-'))]);
try {
  await Promise.all([up(issuer), up(app)]);
  await call('/internal/provision', { body: { ...home, owner: ulid() } });
  const auth = { mode: 'oidc', issuer, clientId, clientSecret: 'local-only' };
  await call('/internal/configure', { body: { ...home, entries: [{ key: 'substrat:auth', value: JSON.stringify(auth) }] } });
  // Ada is the first to sign in, so she is the owner. Björn is let in by her invitation.
  const ada = await tokenOf('dev|ada');
  const { principal } = await call('/api/me', { token: ada });
  const list = await call('/api/lists', { token: ada, body: { name: 'Groceries' } });
  await call(`/api/lists/${String(list['id'])}/items`, { token: ada, body: { text: 'Milk' } });
  await call(`/api/lists/${String(list['id'])}/invites`, { token: ada, body: { email: 'bjorn@example.com' } });
  await call(`/api/members/${String(principal)}/plugin-access`, { token: ada, body: {} });
  await call('/internal/plugins/provision', {
    body: { tenantId: home.tenantId, scopeId: ulid(), home: home.scopeId, plugin: 'notes@0', app: 'todo', contracts: [NOTEPAD_CONTRACT], resolve: 'todo/resolve-person' },
  });
  await call('/api/plugins/notes/notes', { token: ada, body: { text: 'Written in Notes, inside Todo' } });
  console.log(`\nTodo with Notes inside it: ${app}\nSign in as Ada, who may use Notes. Björn may not, until she lets him. Ctrl-C stops it.\n`);
} catch (error) {
  console.error(error);
  stop(1);
}
