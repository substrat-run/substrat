import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LocalTraceStore } from '../src/dev-traces.js';
import { dev } from '../src/dev.js';
import { devOutbound } from '../src/dev-outbound.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const cli = join(repo, 'packages/cli/dist/cli.js');
const dirs: string[] = [];
const children: ChildProcess[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat dev å '));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.pid) {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        continue;
      }
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already stopped */ }
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('substrat dev', () => {
  it('returns the project script exit code unchanged when tracing is off', async () => {
    const dir = temp();
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'node -e "process.exit(7)"' } }));
    expect(await dev({ dir, trace: false })).toBe(7);
    expect(existsSync(join(dir, '.data'))).toBe(false);
  });

  it('hands the dev script the declared outbound hosts a push would send, and the connector mode (#3379)', async () => {
    const dir = temp();
    writeFileSync(join(dir, 'outbound.cjs'), `require('node:fs').writeFileSync('seen.txt', JSON.stringify([process.env.SUBSTRAT_DEV_OUTBOUND, process.env.SUBSTRAT_DEV_CONNECTORS]))`);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'node outbound.cjs' }, substrat: { outbound: ['api.example.com', '*.box.example'] } }));
    expect(await dev({ dir, trace: false, models: false, connectors: 'replay' })).toBe(0);
    const [outbound, mode] = JSON.parse(readFileSync(join(dir, 'seen.txt'), 'utf8')) as [string, string];
    expect([JSON.parse(outbound), mode]).toEqual([['api.example.com', '*.box.example'], 'replay']);
  });

  it('hands over no outbound surface a push would refuse', () => {
    const dir = temp();
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ substrat: { outbound: ['https://api.example.com/'] } }));
    expect(devOutbound(dir)).toEqual({ problem: expect.stringContaining('substrat.outbound is not a list of hosts a push accepts') });
  });

  it("refuses the app's own call to an undeclared host through pnpm and tsx, and sends it with --any-outbound (D-93)", () => {
    const dir = temp();
    const tsx = join(repo, 'node_modules/tsx/dist/cli.mjs');
    // `.invalid` never resolves (RFC 6761), so a call that is sent fails instead of answering.
    writeFileSync(join(dir, 'server.ts'), `
      const said = await fetch('https://api.undeclared.invalid/v1').then(async (r) => [r.status, (await r.json() as any).host], () => ['sent']);
      console.log('ANSWER ' + JSON.stringify(said));
    `);
    writeFileSync(join(dir, 'dev.cjs'), `require('node:child_process').execFileSync(process.execPath, [${JSON.stringify(tsx)}, 'server.ts'], { stdio: 'inherit' })`);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module', scripts: { dev: 'node dev.cjs' }, substrat: { slug: 'acme', outbound: ['api.example.com'] } }));
    const run = (...flags: string[]) => {
      const child = spawnSync(process.execPath, [cli, 'dev', dir, '--no-trace', ...flags], { encoding: 'utf8', timeout: 30_000 });
      return { answer: /ANSWER (.*)/.exec(child.stdout)?.[1], notice: child.stderr.includes("outbound refused: 'api.undeclared.invalid'") };
    };
    expect(run()).toEqual({ answer: '[403,"api.undeclared.invalid"]', notice: true });
    expect(run('--any-outbound')).toEqual({ answer: '["sent"]', notice: false });
  }, 60_000);

  it('runs the project script if the tracing preload cannot load, with one warning', async () => {
    const project = temp();
    writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts: { dev: 'node -e "process.exit(7)"' } }));
    const isolated = temp();
    writeFileSync(join(isolated, 'package.json'), '{"type":"module"}');
    copyFileSync(join(repo, 'packages/cli/dist/dev.js'), join(isolated, 'dev.js'));
    const moduleUrl = pathToFileURL(join(isolated, 'dev.js')).href;
    const script = `const { dev } = await import(${JSON.stringify(moduleUrl)}); process.exitCode = await dev({ dir: ${JSON.stringify(project)} });`;
    const result = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
      child.once('error', reject);
      child.once('exit', (code) => resolve({ code, stderr }));
    });
    expect(result.code).toBe(7);
    expect(result.stderr.match(/warning: local request traces unavailable:/g)).toHaveLength(1);
  });

  it('stores a source-mapped error stack from a traced dev child', () => {
    const dir = temp();
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'node capture.cjs' } }));
    writeFileSync(join(dir, 'boom.cjs'), 'throw new Error("mapped failure");\n//# sourceMappingURL=boom.cjs.map\n');
    writeFileSync(join(dir, 'boom.cjs.map'), JSON.stringify({
      version: 3, file: 'boom.cjs', sources: ['source.ts'], sourcesContent: ['throw new Error("mapped failure");'],
      names: [], mappings: 'AAAA',
    }));
    writeFileSync(join(dir, 'capture.cjs'), `
      const sink = globalThis[Symbol.for('substrat.trace-sink')];
      try { require('./boom.cjs'); } catch (error) {
        sink.step('mapped-request', { type: 'error', atMs: 0, code: null, message: error.message, stack: error.stack });
        sink.end('mapped-request');
      }
    `);

    const child = spawnSync(process.execPath, [cli, 'dev', dir], { encoding: 'utf8', timeout: 10_000 });
    expect(child.status).toBe(0);
    const [trace] = new LocalTraceStore(join(dir, '.data', 'substrat-traces')).traces();
    const error = trace?.steps.find((step) => step.type === 'error');
    expect(error).toMatchObject({ type: 'error', stack: expect.stringContaining('source.ts:1:1') });
  });

  it('preloads through concurrently and tsx watch, then records allowed and denied HTTP calls', async () => {
    // One process launch tests the real inheritance chain; the adapter's own trace suite
    // separately proves that its permission checker supplies these check steps.
    const dir = temp();
    const concurrently = join(repo, 'node_modules/concurrently/dist/bin/concurrently.js');
    const tsx = join(repo, 'node_modules/tsx/dist/cli.mjs');
    // Pass subprocess arguments directly rather than embedding platform paths in shell
    // quotes (JSON's backslash escaping is not cmd.exe quoting).
    writeFileSync(join(dir, 'dev.cjs'), `
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, [${JSON.stringify(concurrently)}, '-k', 'node watch.cjs'], { stdio: 'inherit' });
      child.on('exit', code => { process.exitCode = code; });
    `);
    writeFileSync(join(dir, 'watch.cjs'), `
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, [${JSON.stringify(tsx)}, 'watch', 'server.js'], { stdio: 'inherit' });
      child.on('exit', code => { process.exitCode = code; });
    `);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      scripts: { dev: 'node dev.cjs' },
    }));
    mkdirSync(join(dir, 'node_modules'));
    symlinkSync(join(repo, 'packages/vertical-host/node_modules/hono'), join(dir, 'node_modules/hono'), process.platform === 'win32' ? 'junction' : 'dir');
    const middleware = pathToFileURL(join(repo, 'packages/vertical-host/dist/invocation-log.js')).href;
    writeFileSync(join(dir, 'server.js'), `
      import { createServer } from 'node:http';
      import { Hono } from 'hono';
      import { invocationLog, invocationStampOf } from ${JSON.stringify(middleware)};
      const app = new Hono();
      app.use('*', invocationLog({ allowUnsigned: () => true }));
      app.get('/:answer', (c) => {
        const stamp = invocationStampOf(c.req.raw);
        const allowed = c.req.param('answer') === 'allowed';
        stamp.record.operation = 'demo/read';
        stamp.record.principalKind = 'principal';
        if (!allowed) stamp.record.problemCode = 'permission_denied';
        const sink = globalThis[Symbol.for('substrat.trace-sink')];
        sink.head(stamp.invocationId, { principalKind: 'principal' });
        sink.step(stamp.invocationId, {
          type: 'check', atMs: 0, permission: 'demo:read', entity: null, allowed,
          decidedBy: allowed ? 'role:member' : null,
          requires: allowed ? [] : ['member'], callerHas: allowed ? [] : ['viewer'],
        });
        return c.json({ ok: allowed }, allowed ? 200 : 403);
      });
      const server = createServer(async (req, res) => {
        const response = await app.request(new Request('http://localhost' + req.url, { method: req.method }));
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      });
      server.listen(0, '127.0.0.1', () => console.log('fixture listening on ' + server.address().port));
    `);

    // child.kill('SIGINT') forcibly terminates a Windows process without running its
    // signal handlers. Deliver the event over IPC to exercise dev's real forwarding
    // path, then disconnect so IPC itself does not keep the CLI alive.
    const interrupt = 'data:text/javascript,' + encodeURIComponent(
      "process.on('message', () => { process.disconnect(); process.emit('SIGINT'); });",
    );
    const child = spawn(process.execPath, ['--import', interrupt, cli, 'dev', dir], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'], detached: true,
    });
    children.push(child);
    const stdout = child.stdout;
    if (!stdout) throw new Error('dev stdout was not piped');
    let output = '';
    stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.once('error', (error) => { output += error.message; });
    const stopped = new Promise<number | null>((resolve) => child.once('close', resolve));
    const lines = createInterface({ input: stdout });
    const port = await Promise.race([
      new Promise<number>((resolve) => {
        lines.on('line', (line) => {
          // concurrently prefixes each line with the job name.
          const ready = /fixture listening on (\d+)$/.exec(line);
          if (ready) resolve(Number(ready[1]));
        });
      }),
      stopped.then((code) => { throw new Error(`dev exited before listening (code ${code}): ${output}`); }),
    ]).finally(() => {
      lines.close();
      stdout.resume();
    });
    const allowed = await fetch(`http://127.0.0.1:${port}/allowed`);
    const denied = await fetch(`http://127.0.0.1:${port}/denied`);
    expect([allowed.status, denied.status]).toEqual([200, 403]);
    const ids = [allowed.headers.get('x-substrat-request-id'), denied.headers.get('x-substrat-request-id')];
    expect(ids.every(Boolean)).toBe(true);
    const traces = new LocalTraceStore(join(dir, '.data', 'substrat-traces')).traces();
    expect(traces.map((trace) => trace.invocationId).sort()).toEqual([...ids].sort());
    expect(traces.find((trace) => trace.status === 200)?.steps).toContainEqual(expect.objectContaining({ type: 'check', allowed: true, decidedBy: 'role:member' }));
    expect(traces.find((trace) => trace.status === 403)?.steps).toContainEqual(expect.objectContaining({ type: 'check', allowed: false, requires: ['member'] }));
    await vi.waitFor(() => {
      expect(output).toContain('[substrat trace]');
      expect(output).toContain('requires member; caller has viewer');
    }, { timeout: 2_000, interval: 20 });
    child.send('interrupt');
    await stopped;
    await expect(fetch(`http://127.0.0.1:${port}/allowed`, { signal: AbortSignal.timeout(500) })).rejects.toThrow();
    // Let the listening signal govern startup. Cold Windows runs exceeded 10 s (#3981).
  }, 35_000);
});
