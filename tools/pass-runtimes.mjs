#!/usr/bin/env node
/**
 * D-85 (#3752): build the container-pass runtimes and push them to one account's registry.
 *
 *   node tools/pass-runtimes.mjs                       # build each runtime, print its digest
 *   CLOUDFLARE_ACCOUNT_ID=<id> node tools/pass-runtimes.mjs --push   # and push it there
 *
 * Each runtime is `packages/adapter-cloudflare/pass-runtimes/<runtime>/Dockerfile`, built for
 * linux/amd64 (the only platform Cloudflare's containers run). The tool prints the
 * `PASS_RUNTIME_IMAGES` entries to pin in `packages/control-plane-api/src/pass-runtimes.ts`; a push
 * to a second account yields the same digest, which is why only `<repository>@<digest>` is pinned.
 * Needs Docker, and for `--push` a wrangler that is signed in to the account.
 *
 * A push does not prepare the image for the Containers runtime, and no container of an unprepared
 * image starts. The uploader prepares every pinned image before each upload that carries the pass
 * box (`POST /containers/image-preparations`, #3995), so a new pin needs nothing more here.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIMES = join(ROOT, 'packages/adapter-cloudflare/pass-runtimes');
const push = process.argv.includes('--push');
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (push && !account) {
  console.error('pass-runtimes: --push needs CLOUDFLARE_ACCOUNT_ID, the account whose registry it pushes to.');
  process.exit(2);
}

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...opts })?.trim() ?? '';
const pins = {};
for (const runtime of readdirSync(RUNTIMES)) {
  const repository = `substrat-pass-${runtime}`;
  const local = `${repository}:latest`;
  run('docker', ['build', '--platform', 'linux/amd64', '-t', local, join(RUNTIMES, runtime)], { stdio: ['ignore', 'inherit', 'inherit'] });
  if (!push) {
    console.log(`${runtime}: built ${local} (${run('docker', ['image', 'inspect', '--format', '{{.Id}}', local])})`);
    continue;
  }
  execFileSync('npx', ['-y', 'wrangler@latest', 'containers', 'push', local], { stdio: 'inherit', env: process.env });
  const digests = JSON.parse(run('docker', ['image', 'inspect', '--format', '{{json .RepoDigests}}', local]));
  const pushed = digests.find((d) => d.startsWith(`registry.cloudflare.com/${account}/${repository}@`));
  if (!pushed) {
    console.error(`pass-runtimes: ${runtime} has no digest in ${account}'s registry after the push (${digests.join(', ')})`);
    process.exit(1);
  }
  pins[runtime] = pushed.slice(`registry.cloudflare.com/${account}/`.length);
}
if (push) {
  console.log('\nPin these in packages/control-plane-api/src/pass-runtimes.ts:\n');
  for (const [runtime, image] of Object.entries(pins)) console.log(`  '${runtime}': '${image}',`);
}
