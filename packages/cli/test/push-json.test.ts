import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { expect, it } from 'vitest';
import { vertical } from './push-harness.js';

const cli = new URL('../dist/cli.js', import.meta.url).href;
function run(mode: string, exit: number) {
  const dir = vertical([{ id: '@acme/helpdesk' }]);
  const args = mode === 'review' ? ['promote', 'helpdesk', '--review-only', '--version', 'v2']
    : ['push', dir, '--skip-lint', '--version', '1.0.0', ...(mode === 'check' ? ['--check'] : mode === 'plain' ? [] : ['--promote', 'prod'])];
  try {
    const r = spawnSync(process.execPath, ['--input-type=module'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: dir, USERPROFILE: dir, SUBSTRAT_CP_URL: 'https://cp.example.test/api', SUBSTRAT_SERVICE_TOKEN: 'fixture-only' },
      input: `
        process.argv = [process.execPath, 'cli', ...${JSON.stringify(args)}, '--json'];
        const mode = ${JSON.stringify(mode)};
        const page = entries => Response.json({ entries, nextCursor:null });
        globalThis.fetch = async (url, init) => {
          const path = new URL(url).pathname;
          if (path.endsWith('/deploy')) {
            if (mode === 'failed') return Response.json({detail:'bad build'}, {status:422});
            return Response.json({id:'v2',verticalSlug:'helpdesk',admission:mode === 'pending' ? 'pending' : 'admitted',
              deploymentRef:'r',warnings:['warning'],dataLoss:{status:'skipped',why:'fixture'}});
          }
          if (path.endsWith('/promote')) {
            if (mode.startsWith('waiver')) return Response.json({reason:'pre_promote_copy_failed', detail:'copy failed'}, {status:412});
            if (mode === 'lost') throw new Error('connection lost');
            if (mode === 'denied') return Response.json({detail:'forbidden'}, {status:403});
            if (mode === 'counts' || mode === 'other') return Response.json({
              detail:'promoted and served, but an app still on its own version was not moved onto the serving script: ' +
                'this bind drops or re-versions 2 exported event type(s) that 3 installed app(s) in this tenant import — ' +
                'their edges would stop delivering it. Acknowledge it explicitly (exportBreak) to bind, or bind a version that keeps the export. ' +
                (mode === 'counts' ? 'Promote again with the export-break acknowledgement to move it' : 'Another conflict'),
            }, {status:409});
            if (mode === 'stranded') return Response.json({detail:'install not moved', exportBreaks:{affected:[
              {scopeId:'s1', vertical:'todo', type:'ticket.opened', schemaVersion:1, incoming:null},
            ]}}, {status:409});
            if (mode === 'digest') return Response.json({detail:'promotion changes migrations — acknowledge it explicitly to promote'}, {status:409});
            if (mode === 'waiting' || mode === 'unreadable') return Response.json({detail:'promotion changes migrations — acknowledge it explicitly to promote'}, {status:409});
            return Response.json({channel:'prod',versionId:'v2'});
          }
          if (mode === 'unreadable') return Response.json({detail:'unavailable'}, {status:503});
          if (path.endsWith('/versions')) return page(['v1','v2','v3'].map(id=>({id,version:id,admission:'admitted'})));
          if (mode.startsWith('waiver')) {
            if (path.endsWith('/channels')) return page(mode === 'waiver-first' ? [] : [{channel:'prod',versionId:'v2'}]);
            if (path.endsWith('/migrations')) {
              const base = new URL(url).searchParams.get('base');
              const review = mode === 'waiver-unbound' ? undefined : {base, digest:'b'.repeat(64)};
              return Response.json({migrations:null,review});
            }
          }
          if (path.endsWith('/channels')) return page([{channel:'prod',versionId:mode === 'stranded' || mode === 'counts' ? 'v2' : 'v1'}]);
          if (path.endsWith('/registry')) return Response.json({registry:mode === 'digest' ? {permissions:[], roles:[], entityGrants:[]} : null});
          if (path.endsWith('/migrations')) return Response.json({migrations:mode === 'digest' ? {baseline:'version',added:[],changed:[],total:0,truncated:false} : null,review:{base:'v1',digest:'a'.repeat(64)}});
          if (path.endsWith('/promote-impact')) return Response.json({affected:[]});
          throw new Error(path);
        };
        await import(${JSON.stringify(cli)});
      `,
    });
    expect(r.status, r.stderr).toBe(exit);
    if (mode === 'lost') expect(r.stderr).toContain('The outcome of this request is unknown. prod names v1.');
    expect(r.stdout + r.stderr).not.toContain('fixture-only');
    return JSON.parse(r.stdout);
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
}

it.each([
  ['live', 0, 'live', 'v2', []],
  ['plain', 0, 'waiting', 'v2', ['promotion']],
  ['pending', 2, 'waiting', 'v2', ['admission']],
  ['failed', 1, 'failed', null, []],
  ['other', 1, 'failed', 'v2', []],
  ['denied', 1, 'failed', 'v2', []],
  ['waiver-unbound', 1, 'failed', 'v2', []],
  ['unreadable', 1, 'failed', 'v2', []],
  ['lost', 1, 'failed', 'v2', []],
] as const)('reports %s as one result', (mode, exit, outcome, version, needs) => {
  expect(run(mode, exit)).toEqual({ outcome, version, needs, review:null });
});

it('returns the exact review of the pushed version, even after another push', () => {
  const review = run('review', 0);
  expect(review.incoming.versionId).toBe('v2');
  expect(review.needs).toEqual(['--ack-permissions', '--ack-migrations']);
  expect(run('waiting', 2)).toEqual({ outcome:'waiting', version:'v2', needs:review.needs, review });
});

it('keeps the existing check artifact', () => {
  expect(Object.keys(run('check', 0)).sort()).toEqual(['digest','registry']);
});

it('keeps the migration gate when only the class digest changed', () => {
  const {needs, review} = run('digest', 2);
  expect(needs).toEqual(['--ack-migrations']);
  expect(review.needs).toEqual(needs);
  expect(review.command).toContain('--ack-migrations --review v1:');
  expect(review.text).toContain('Durable Object classes: not known');
});

it('shows affected apps when the channel moved but an install could not', () => {
  const {needs, review} = run('stranded', 2);
  expect(needs).toEqual(['--ack-export-break']);
  expect(review.exportBreaks.affected[0]).toMatchObject({scopeId:'s1', vertical:'todo'});
  expect(review.command).toContain('--ack-export-break');
  expect(review.text).toContain('todo (scope s1)');
  expect(review.text).not.toContain('nothing to promote');
});

it('keeps the host counts when no affected app list is available after serving', () => {
  const {needs, review} = run('counts', 2);
  expect(needs).toEqual(['--ack-export-break']);
  expect(review.exportBreakCounts).toEqual({eventTypes:2, apps:3});
  expect(review.command).toContain('--ack-export-break');
  expect(review.text).toContain('2 exported event type(s) imported by 3 installed app(s)');
});

it.each([['waiver-first', '-'], ['waiver-same', 'v2']])('binds a copy waiver even without a diff (%s)', (mode, base) => {
  const { needs, review } = run(mode, 2);
  expect(needs).toEqual(['--without-copy']);
  expect(review.review).toBe(`${base}:${'b'.repeat(64)}`);
  expect(review.command).toContain(`--without-copy --review ${review.review}`);
});
