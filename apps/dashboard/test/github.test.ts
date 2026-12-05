import { describe, it, expect } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import nacl from 'tweetnacl';
import { blake2b } from '@noble/hashes/blake2b';
import { deployWorkflowYaml, githubConfig, installUrl, installationAccount, labelPullRequest, listInstallationRepos, listRepoBranches, setupRepoCi } from '../src/github.js';
import { sealForGithub } from '../src/github-seal.js';

/**
 * The GitHub App boundary (connections.md §3.5.1). The one part that can only fail at
 * runtime is the crypto: a PKCS#8 PEM imported into Web Crypto and used to sign an
 * RS256 App JWT. So this generates a REAL RSA keypair, drives the client with a fake
 * GitHub (the injected `fetchImpl`), and verifies the JWT it produced actually verifies
 * against the public key — proving the PEM import + sign path works, without a network.
 */
describe('GitHub App client', () => {
  // A real 2048-bit RSA key. NOTE: GitHub's App-key download is PKCS#1
  // ("BEGIN RSA PRIVATE KEY"), not PKCS#8 — both formats are covered below.
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const pkcs1Pem = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;

  interface Call {
    url: string;
    method: string;
    authorization: string | null;
  }

  /** A fake GitHub: records each call + its auth header, answers the three endpoints. */
  function fakeGithub() {
    const calls: Call[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, method: init?.method ?? 'GET', authorization: new Headers(init?.headers).get('authorization') });
      const body =
        u.includes('/access_tokens')
          ? { token: 'ghs_installation_token' }
          : /\/app\/installations\/\d+$/.test(u)
            ? { account: { login: 'acme-inc' } }
            : u.includes('/installation/repositories')
              ? { repositories: [{ full_name: 'acme-inc/hr-portal', default_branch: 'main', private: true, updated_at: '2026-07-20T10:00:00Z' }] }
              : /\/repos\/[^/]+\/[^/]+\/branches/.test(u)
                ? [{ name: 'main' }, { name: 'develop' }]
                : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    return { calls, fetchImpl };
  }

  const cfgFor = (fetchImpl: typeof globalThis.fetch) =>
    githubConfig({ GITHUB_APP_ID: '123456', GITHUB_APP_SLUG: 'substrat-import', GITHUB_APP_PRIVATE_KEY: privateKeyPem }, fetchImpl)!;

  /** Verify an RS256 JWT against our public key (the check GitHub itself performs). */
  async function jwtIsValidRs256(jwt: string): Promise<{ ok: boolean; iss: string }> {
    const [h, p, s] = jwt.split('.');
    const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
    const key = await crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const sig = Uint8Array.from(atob(s!.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, new TextEncoder().encode(`${h}.${p}`));
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(p!.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
    return { ok, iss: claims.iss };
  }

  it('returns null config when the App secrets are absent', () => {
    expect(githubConfig({})).toBeNull();
    expect(githubConfig({ GITHUB_APP_ID: '1', GITHUB_APP_SLUG: 's' })).toBeNull(); // missing key
  });

  it('builds the install URL with the slug and carries the signed state', () => {
    const cfg = cfgFor(fakeGithub().fetchImpl);
    const url = installUrl(cfg, 'signed.state.token');
    expect(url).toBe('https://github.com/apps/substrat-import/installations/new?state=signed.state.token');
  });

  it('signs a real, verifiable RS256 App JWT to resolve the installation account', async () => {
    const { calls, fetchImpl } = fakeGithub();
    const account = await installationAccount(cfgFor(fetchImpl), '987');
    expect(account).toBe('acme-inc');

    // The call went to the right endpoint as the App (Bearer <jwt>), and that JWT is a
    // genuine RS256 signature over our key with iss = the App id — GitHub would accept it.
    expect(calls[0]!.url).toBe('https://api.github.com/app/installations/987');
    const bearer = calls[0]!.authorization!;
    expect(bearer.startsWith('Bearer ')).toBe(true);
    const verdict = await jwtIsValidRs256(bearer.slice('Bearer '.length));
    expect(verdict.ok).toBe(true);
    expect(verdict.iss).toBe('123456');
  });

  it('accepts a private key stored as a single line with literal \\n escapes', async () => {
    // The Cloudflare-secret failure mode: a multi-line PEM pasted as one line, its
    // newlines encoded as the two characters backslash+n. The client must normalize
    // these or atob chokes on the leftover backslash.
    const singleLinePem = privateKeyPem.replace(/\n/g, '\\n');
    const { calls, fetchImpl } = fakeGithub();
    const cfg = githubConfig(
      { GITHUB_APP_ID: '123456', GITHUB_APP_SLUG: 'substrat-import', GITHUB_APP_PRIVATE_KEY: singleLinePem },
      fetchImpl,
    )!;
    const account = await installationAccount(cfg, '987');
    expect(account).toBe('acme-inc');
    const verdict = await jwtIsValidRs256(calls[0]!.authorization!.slice('Bearer '.length));
    expect(verdict.ok).toBe(true);
  });

  it('accepts a PKCS#1 key exactly as GitHub downloads it (BEGIN RSA PRIVATE KEY)', async () => {
    // The real-world failure mode this guards: the downloaded .private-key.pem pasted
    // straight into the secret. Web Crypto only imports PKCS#8, so the client must
    // wrap the PKCS#1 DER — a raw import would throw DataError on every call.
    const { calls, fetchImpl } = fakeGithub();
    const cfg = githubConfig(
      { GITHUB_APP_ID: '123456', GITHUB_APP_SLUG: 'substrat-import', GITHUB_APP_PRIVATE_KEY: pkcs1Pem },
      fetchImpl,
    )!;
    const account = await installationAccount(cfg, '987');
    expect(account).toBe('acme-inc');
    const verdict = await jwtIsValidRs256(calls[0]!.authorization!.slice('Bearer '.length));
    expect(verdict.ok).toBe(true);
  });

  it('accepts a single-line PKCS#1 key with literal \\n escapes', async () => {
    const { calls, fetchImpl } = fakeGithub();
    const cfg = githubConfig(
      { GITHUB_APP_ID: '123456', GITHUB_APP_SLUG: 'substrat-import', GITHUB_APP_PRIVATE_KEY: pkcs1Pem.replace(/\n/g, '\\n') },
      fetchImpl,
    )!;
    const account = await installationAccount(cfg, '987');
    expect(account).toBe('acme-inc');
    const verdict = await jwtIsValidRs256(calls[0]!.authorization!.slice('Bearer '.length));
    expect(verdict.ok).toBe(true);
  });

  it('mints an installation token, then lists repos with it', async () => {
    const { calls, fetchImpl } = fakeGithub();
    const repos = await listInstallationRepos(cfgFor(fetchImpl), '987');
    expect(repos).toEqual([
      { fullName: 'acme-inc/hr-portal', defaultBranch: 'main', private: true, updatedAt: '2026-07-20T10:00:00Z' },
    ]);

    // First mints a token as the App (Bearer JWT, POST), then lists repos as the
    // installation (token <installation token>). Two distinct credentials, right order.
    const tokenCall = calls.find((c) => c.url.includes('/access_tokens'))!;
    expect(tokenCall.method).toBe('POST');
    expect(tokenCall.authorization!.startsWith('Bearer ')).toBe(true);
    const reposCall = calls.find((c) => c.url.includes('/installation/repositories'))!;
    expect(reposCall.authorization).toBe('token ghs_installation_token');
  });

  it('lists a repo’s branches with the installation token', async () => {
    const { calls, fetchImpl } = fakeGithub();
    const branches = await listRepoBranches(cfgFor(fetchImpl), '987', 'acme-inc/hr-portal');
    expect(branches).toEqual([{ name: 'main' }, { name: 'develop' }]);
    const call = calls.find((c) => c.url.includes('/branches'))!;
    expect(call.url).toContain('/repos/acme-inc/hr-portal/branches');
    expect(call.authorization).toBe('token ghs_installation_token');
  });

  describe('one-click CI setup (setupRepoCi)', () => {
    // A real X25519 repo key, exactly as GitHub's actions/secrets/public-key serves one —
    // so the test can DECRYPT what the client sealed and prove GitHub could too.
    const repoKey = nacl.box.keyPair();
    const repoKeyB64 = Buffer.from(repoKey.publicKey).toString('base64');

    interface WriteCall {
      url: string;
      method: string;
      body?: unknown;
    }

    /** A fake GitHub for the CI-setup flow. `existingSha` simulates an already-present workflow. */
    function fakeCiGithub(opts: {
      existingSha?: string;
      existingContent?: string;
      rootStatus?: number;
      secretStatus?: number;
      keyStatus?: number;
    } = {}) {
      const writes: WriteCall[] = [];
      const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        const method = init?.method ?? 'GET';
        if (method !== 'GET' && u.includes('/repos/')) {
          writes.push({ url: u, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        }
        if (u.includes('/access_tokens')) return json({ token: 'ghs_installation_token' });
        if (u.includes('/actions/secrets/public-key')) {
          return json({ key: repoKeyB64, key_id: 'key-1' }, opts.keyStatus ?? 200);
        }
        if (u.includes('/actions/secrets/')) return json({}, opts.secretStatus ?? 201);
        if (u.includes('/contents/') && method === 'GET') {
          const existing = opts.existingSha
            ? {
              type: 'file', sha: opts.existingSha, encoding: 'base64',
              content: opts.existingContent === undefined ? undefined : Buffer.from(opts.existingContent).toString('base64'),
            }
            : { message: 'Not Found' };
          return json(existing, opts.existingSha ? 200 : 404);
        }
        if (u.includes('/contents/') && method === 'PUT') return json({ content: {} }, 201);
        if (u.includes('/contents?ref=')) return json([], opts.rootStatus ?? 200);
        return json({});
      }) as unknown as typeof globalThis.fetch;
      return { writes, fetchImpl };
    }

    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    const input = {
      repoFullName: 'acme-inc/hr-portal',
      branch: 'main',
      slug: 'hr-portal',
      workflowPath: '.github/workflows/substrat-deploy.yml',
      workflowContent: 'name: Deploy\n',
      secretName: 'SUBSTRAT_SERVICE_TOKEN',
      secretValue: 'spt1.payload.sig',
      seal: sealForGithub,
    };

    it('writes the sealed secret first, then commits the workflow — and the seal decrypts', async () => {
      const { writes, fetchImpl } = fakeCiGithub();
      const result = await setupRepoCi(cfgFor(fetchImpl), '987', input);
      expect(result).toEqual({ workflowUpdated: false });

      // Order: secret BEFORE workflow (the commit triggers the first CI run).
      expect(writes.map((w) => w.url.split('/repos/')[1])).toEqual([
        'acme-inc/hr-portal/actions/secrets/SUBSTRAT_SERVICE_TOKEN',
        'acme-inc/hr-portal/contents/.github/workflows/substrat-deploy.yml',
      ]);

      // The secret is a genuine libsodium sealed box for the repo key: opening it with
      // the repo's secret key (what GitHub does server-side) yields the token verbatim.
      const secretBody = writes[0]!.body as { encrypted_value: string; key_id: string };
      expect(secretBody.key_id).toBe('key-1');
      const sealed = Uint8Array.from(Buffer.from(secretBody.encrypted_value, 'base64'));
      const epk = sealed.slice(0, 32);
      const nonce = blake2b.create({ dkLen: 24 }).update(epk).update(repoKey.publicKey).digest();
      const opened = nacl.box.open(sealed.slice(32), nonce, epk, repoKey.secretKey);
      expect(opened).not.toBeNull();
      expect(new TextDecoder().decode(opened!)).toBe('spt1.payload.sig');

      // The workflow commit: new file (no sha), right branch, content round-trips.
      const wf = writes[1]!.body as { content: string; branch: string; sha?: string; message: string };
      expect(wf.branch).toBe('main');
      expect(wf.sha).toBeUndefined();
      expect(Buffer.from(wf.content, 'base64').toString()).toBe('name: Deploy\n');
    });

    it('updates an existing workflow via its blob sha', async () => {
      const { writes, fetchImpl } = fakeCiGithub({
        existingSha: 'abc123',
        existingContent: deployWorkflowYaml({ branch: 'main', slug: input.slug, cpUrl: 'https://console.example/api', release: 'changesets' }),
      });
      const result = await setupRepoCi(cfgFor(fetchImpl), '987', input);
      expect(result).toEqual({ workflowUpdated: true });
      const wf = writes[1]!.body as { sha?: string };
      expect(wf.sha).toBe('abc123');
    });

    it.each([
      ['another app', deployWorkflowYaml({ branch: 'main', slug: 'inventory', cpUrl: 'https://console.example/api' })],
      ['a workflow it did not generate', 'name: Deploy manually\n'],
      ['an unreadable workflow', undefined],
    ])('refuses to replace %s before it writes either the secret or the workflow', async (_label, existingContent) => {
      const { writes, fetchImpl } = fakeCiGithub({
        existingSha: 'abc123',
        ...(existingContent === undefined ? {} : { existingContent }),
      });
      expect(await setupRepoCi(cfgFor(fetchImpl), '987', input)).toEqual({ workflowConflict: true });
      expect(writes).toEqual([]);
    });

    it('treats a 404 with unreadable branch contents as missing permissions, before setting the secret', async () => {
      const { writes, fetchImpl } = fakeCiGithub({ rootStatus: 404 });
      expect(await setupRepoCi(cfgFor(fetchImpl), '987', input)).toEqual({ needsPermissions: true });
      expect(writes).toEqual([]);
    });

    const wf = (release?: 'trunk' | 'changesets') =>
      deployWorkflowYaml({ branch: 'main', slug: 'hr-portal', cpUrl: 'https://console.example/api', ...(release ? { release } : {}) });

    it('generates a workflow that installs dependencies before the push', () => {
      const yaml = wf();
      // `substrat push` runs the repo's own build (wrangler custom build), so the
      // repo's devDependencies must be on disk before the push step — regression
      // guard: the first generated workflow had no install step at all.
      const install = yaml.indexOf('pnpm install --frozen-lockfile');
      const push = yaml.indexOf('npx @substrat-run/cli push . --slug hr-portal | tee push.out');
      expect(install).toBeGreaterThan(-1);
      expect(push).toBeGreaterThan(install);
      // The platform builds with pnpm whatever the repo holds, so this installs no other way (#2959).
      expect(yaml).toContain('run: corepack enable && pnpm install --frozen-lockfile');
      for (const line of ['yarn', 'package-lock.json', 'npm ci', ' npm install', '$PM']) {
        expect(yaml).not.toContain(line);
      }
      expect(yaml).toContain('branches: [main]');
      expect(yaml).toContain('SUBSTRAT_CP_URL: https://console.example/api');
      expect(yaml).toContain('SUBSTRAT_SERVICE_TOKEN: ${{ secrets.SUBSTRAT_SERVICE_TOKEN }}');
      // The deploy job now only fires on push — the same file also handles PRs.
      expect(yaml).toContain("if: github.event_name == 'push'");
    });

    it('serializes prod promotions without dropping one', () => {
      const yaml = wf();
      // A group alone is not enough: with the default `queue: single` only one run may sit
      // pending, so of three merges landing together the middle one is evicted and never
      // deploys — the same lost promotion the group was added to prevent. `queue: max` lets
      // up to 100 wait instead. It buys no ordering (GitHub does not guarantee that), and it
      // is invalid beside `cancel-in-progress: true`, which is why the job never carries that.
      expect(yaml).toContain(
        'concurrency:\n      group: substrat-deploy-hr-portal-prod\n      queue: max\n      cancel-in-progress: false',
      );
      expect(yaml).not.toContain('cancel-in-progress: true');
    });

    it('gates every push and preview on the project own checks (#955)', () => {
      // A push IS a release. Outside this monorepo the hosted push path is the only path a
      // customer has, so a workflow that goes checkout → install → build → push leaves every
      // mechanical rule the platform advertises — the layer rules, the type checker, the
      // suite — advisory. The gate has to sit BEFORE the upload in each job that uploads.
      const GATE = '- name: Gate the push (typecheck, tests, layer rules)';
      const yaml = deployWorkflowYaml({
        branch: 'main',
        slug: 'auth-server',
        cpUrl: 'https://console.example/api',
        path: 'demos/auth-server',
      });
      const [deployJob = '', previewJobs = ''] = yaml.split('\n  preview:\n');
      const [previewJob = '', cleanupJob = ''] = previewJobs.split('\n  preview_cleanup:\n');
      for (const [job, upload] of [
        [deployJob, 'push demos/auth-server --slug auth-server | tee push.out'],
        [previewJob, 'preview create demos/auth-server --slug auth-server --tag'],
      ] as const) {
        const gate = job.indexOf(GATE);
        expect(gate).toBeGreaterThan(job.indexOf('- name: Build workspace dependencies'));
        expect(job.indexOf(upload)).toBeGreaterThan(gate);
      }
      // The reap job uploads nothing and never checks the repo out — nothing to gate.
      expect(cleanupJob).not.toContain(GATE);

      // The three names are the gates `npm create substrat` writes into a scaffold, and each
      // runs only if THIS package declares it — read from the package's manifest, run from
      // the package's directory.
      expect(yaml).toContain('for s in typecheck test lint:boundaries; do');
      expect(yaml).toContain(`'demos/auth-server/package.json' "$1"; }`);
      expect(yaml).toContain(`if declares "$s"; then ( cd demos/auth-server && pnpm run "$s" )`);
      // Never the repo root, even in a monorepo: the build step above builds the vertical's
      // dependency closure and nothing else, so a root script is free to need a tool this job
      // never built. Falling back to the root `lint:boundaries` is how the first version of
      // this gate died, on a `packages/boundary-lint/dist` that was correctly absent.
      expect(yaml.slice(yaml.indexOf(GATE))).not.toContain(`declares 'package.json'`);
      // `set -e` is what turns a violation into a failed job rather than a logged one.
      expect(yaml.slice(yaml.indexOf(GATE))).toContain('set -euo pipefail');
      // A repo that declares none of them still deploys — this file is regenerated into
      // repos that predate the gate — but it must never report itself as gated.
      expect(yaml).toContain('this push is UNGATED');

      // The single-package shape gates too, against its own package.json.
      const root = wf();
      expect(root).toContain(GATE);
      expect(root.indexOf(GATE)).toBeLessThan(root.indexOf('cli push . --slug hr-portal | tee push.out'));
      expect(root).toContain(`'package.json' "$1"; }`);
      expect(root).toContain(`if declares "$s"; then ( cd . && pnpm run "$s" )`);
    });

    it('never hard-codes a fabricated version coordinate', () => {
      // Regression on #509 ask (e): the first generated workflow pushed
      // `--version 0.1.${{ github.run_number }}`, which claimed a real registry patch
      // coordinate on every run and punched holes in the version sequence. Trunk mode now
      // lets the registry bump; every non-release push must carry a PRERELEASE label,
      // which `nextVersion`'s anchored parse skips.
      for (const yaml of [wf('trunk'), wf('changesets')]) {
        expect(yaml).not.toContain('--version 0.1.${{ github.run_number }}');
        expect(yaml).toContain('--version "$BASE-test.${{ github.run_number }}"');
      }
    });

    it('releases on every merge in trunk mode, and only on a version move in changesets mode', () => {
      expect(wf('trunk')).toContain('push . --slug hr-portal | tee push.out');
      const cs = wf('changesets');
      // The repo owns the version, so the merge that lands a changeset must not release —
      // only the merge that moves package.json does.
      expect(cs).toContain('push . --slug hr-portal --version "$CUR" | tee push.out');
      expect(cs).toContain('if [ "$CUR" = "$PREV" ]; then');
      expect(cs).toContain('git show HEAD^:package.json');
      // …which needs more than a shallow clone of one commit to diff against.
      expect(cs).toContain('fetch-depth: 2');
    });

    it.each(['trunk', 'changesets'] as const)('leaves a pending version for staff in %s mode', (release) => {
      const deploy = wf(release).split('\n  preview:\n')[0]!;
      const [prod = '', testScope = ''] = deploy.split('- name: Update the test environment');
      const pending = 'if [[ "$PUSHED" == *" is pending;"* ]]; then';
      expect(prod).toContain('PUSHED=$(grep -m1 \'^✓ pushed \' push.out || true)');
      expect(prod).toContain(pending);
      expect(prod.indexOf(pending)).toBeLessThan(prod.indexOf('gh api'));
      expect(prod).toContain('prod promotion skipped.');
      expect(testScope).toContain(pending);
      expect(testScope.indexOf(pending)).toBeLessThan(testScope.indexOf('cli scope bind'));
      expect(testScope).toContain('test scope binding skipped.');
    });

    it('promotes only while the run still owns the release coordinate (#1216)', () => {
      // The concurrency group serializes the queue but does NOT order it — GitHub says so
      // outright — so a run holding an older commit can resume after a newer one already
      // promoted. `push` patch-bumps without reading the commit, so the inversion would put
      // OLDER code behind a HIGHER version number, invisible everywhere but in behaviour.
      // The push and the pointer move are therefore split, with the guard between them —
      // right before the promote, where the race window is two commands, not a build.
      const trunk = wf('trunk');
      expect(trunk).toContain('gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha');
      expect(trunk).toContain('if [ "$TIP" != "$GITHUB_SHA" ]; then');
      expect(trunk).toContain('cli promote hr-portal --version "$VID"');
      // The skip is loud, and the version stays uploaded — only the pointer move is skipped.
      expect(trunk).toContain('::warning::main has moved past');
      // The tip is read through the API with the default read-only token, not local git —
      // the checkout dropped its credentials (persist-credentials: false).
      expect(trunk).toContain('GH_TOKEN: ${{ github.token }}');
      // In changesets mode the release coordinate is the VERSION, not the commit: a
      // changeset-only merge moves the tip without releasing, and its own run skips prod
      // entirely, so a commit-tip guard would leave a release pushed but never promoted.
      const cs = wf('changesets');
      expect(cs).toContain('"repos/$GITHUB_REPOSITORY/contents/package.json?ref=main"');
      expect(cs).toContain('if [ "$TIPV" != "$CUR" ]; then');
      expect(cs).toContain('cli promote hr-portal --version "$VID"');
      expect(cs).not.toContain('git/ref/heads');
      // Neither mode promotes on the push itself any more — that is the whole point.
      expect(trunk).not.toContain('--promote');
      expect(cs).not.toContain('--promote');
      // `#` and `&` are legal in a git ref name but would truncate the API URL's query or
      // path, and the failure lands AFTER the push — a version uploaded, never promoted.
      // Encoded per segment, so a nested branch name keeps the `/` the ref path needs.
      const at = (branch: string, release?: 'trunk' | 'changesets') =>
        deployWorkflowYaml({ branch, slug: 'hr-portal', cpUrl: 'https://console.example/api', ...(release ? { release } : {}) });
      expect(at('release#a&b')).toContain('git/ref/heads/release%23a%26b');
      expect(at('feat/x')).toContain('git/ref/heads/feat/x');
      expect(at('release#a&b', 'changesets')).toContain('contents/package.json?ref=release%23a%26b');
      expect(at('feat/x', 'changesets')).toContain('contents/package.json?ref=feat/x');
    });

    it('rebinds a long-lived test scope on every merge, when the repo declares one', () => {
      const yaml = wf();
      // "Tracks main" stays a CI step rather than a platform setting (#509 §3) — gated on a
      // repo variable so one generated file serves projects with and without a test env.
      expect(yaml).toContain("if: vars.SUBSTRAT_TEST_SCOPE_ID != ''");
      // The id reaches bash through `env`, and the script reads the ENV VAR. Asserted as two
      // halves because the pair is the point: an expression interpolated into a `run:` block is
      // substituted into the script text before bash parses it, so a value carrying shell
      // syntax executes — next to a live SUBSTRAT_SERVICE_TOKEN. This test pinned that exact
      // shape until it was fixed, so it now pins the safe one instead.
      expect(yaml).toContain('SUBSTRAT_TEST_SCOPE_ID: ${{ vars.SUBSTRAT_TEST_SCOPE_ID }}');
      expect(yaml).toContain('scope bind "$SUBSTRAT_TEST_SCOPE_ID" --version "$VID" --snapshot');
      // The variable is referenced EXACTLY twice, and both are safe by construction: an `if:`
      // is an expression context that never reaches a shell, and the `env:` line is the
      // passthrough. Counting beats matching the one spelling that was wrong — `scope bind
      // "${{ vars.… }}"` interpolates just the same, and so does any future line that reaches
      // for the expression again. A third occurrence anywhere fails this, whatever it looks like.
      expect(yaml.match(/vars\.SUBSTRAT_TEST_SCOPE_ID/g)).toHaveLength(2);
      expect(yaml).not.toMatch(/scope bind[^\n]*\$\{\{/);
    });

    it('generates PR-preview jobs that create on open/sync and reap on close, previewing every PR', () => {
      const yaml = deployWorkflowYaml({ branch: 'main', slug: 'hr-portal', cpUrl: 'https://console.example/api', previews: 'every-pr' });
      // The PR trigger drives both the create and the cleanup jobs.
      expect(yaml).toContain('pull_request:');
      expect(yaml).toContain('types: [opened, synchronize, reopened, closed]');
      // Create/update on any non-close PR event; reap on close. Tag is the PR number, so
      // successive pushes rebind the same preview and closing reaps exactly it.
      const prWithCredentials = "if: github.event_name == 'pull_request' && github.event.pull_request.user.login != 'dependabot[bot]'";
      expect(yaml).toContain(`${prWithCredentials} && github.event.action != 'closed'`);
      expect(yaml).toContain(`${prWithCredentials} && github.event.action == 'closed'`);
      expect(yaml).toContain(
        'preview create . --slug hr-portal --tag pr-${{ github.event.number }}',
      );
      expect(yaml).toContain(
        'preview delete --slug hr-portal --tag pr-${{ github.event.number }}',
      );
      // The create and cleanup jobs serialize for this app and PR. Another app keeps its own queue.
      expect(yaml.match(/concurrency: substrat-preview-[^\n]+/g)).toEqual([
        'concurrency: substrat-preview-hr-portal-${{ github.event.number }}',
        'concurrency: substrat-preview-hr-portal-${{ github.event.number }}',
      ]);
      expect(yaml).toContain('pull-requests: write');
      // A failed preview push must fail the step (pipefail) rather than let a masked
      // non-zero exit fall through to a comment pointing at a garbage URL.
      expect(yaml).toContain('set -euo pipefail');
    });

    it('passes what a fork copies through three optional variables, so an unset one copies prod whole (#3232)', () => {
      const yaml = deployWorkflowYaml({ branch: 'main', slug: 'hr-portal', cpUrl: 'https://console.example/api', previews: 'every-pr' });
      for (const [name, flag] of [
        ['SUBSTRAT_PREVIEW_SAMPLE', '--sample'],
        ['SUBSTRAT_PREVIEW_MAX_ROWS', '--max-rows'],
        ['SUBSTRAT_PREVIEW_SAMPLE_OVER_CAP', '--sample-over-cap'],
      ]) {
        // Read into the step's env, and passed as a flag only when set (`:+`), never interpolated into the script.
        expect(yaml.split(`vars.${name} `)).toHaveLength(2);
        expect(yaml).toContain(`${name}: \${{ vars.${name} }}`);
        expect(yaml).toContain(`\${${name}:+${flag} "$${name}"}`);
      }
    });

    it('previews on request only a PR carrying the preview label, and every PR otherwise', () => {
      const base = { branch: 'main', slug: 'hr-portal', cpUrl: 'https://console.example/api' };
      // `on-request` is the default: a PR previews only when somebody asks.
      expect(deployWorkflowYaml({ ...base, previews: 'on-request' })).toBe(deployWorkflowYaml(base));
      expect(deployWorkflowYaml({ ...base, previews: 'every-pr' })).toContain('types: [opened, synchronize, reopened, closed]');
      const yaml = deployWorkflowYaml(base);
      const previewJob = yaml.split('\n  preview:\n')[1]!.split('\n  preview_cleanup:\n')[0]!;
      // The label is added by an event of its own, so `labeled` has to start the workflow.
      expect(yaml).toContain('types: [opened, synchronize, reopened, labeled, closed]');
      // On the PR (a push to a labelled PR rebuilds; an unlabelled one builds nothing), and on a
      // `labeled` delivery only when it is this label.
      expect(previewJob).toContain("contains(github.event.pull_request.labels.*.name, 'preview') &&");
      // A closed PR can still be labelled; only `closed` reaps, so that preview would outlive it.
      expect(previewJob).toContain(
        "(github.event.action != 'labeled' || (github.event.label.name == 'preview' && github.event.pull_request.state == 'open'))",
      );
      expect(previewJob).toContain("github.event.action != 'closed' &&");
      expect(previewJob).toContain("github.event.pull_request.user.login != 'dependabot[bot]' &&");
      // Closing still reaps, labelled or not: a PR whose label was removed may hold a preview.
      expect(yaml).toContain("if: github.event_name == 'pull_request' && github.event.pull_request.user.login != 'dependabot[bot]' && github.event.action == 'closed'");
      expect(yaml).not.toContain('unlabeled');
    });

    it('offers an opt-in per-build preview that is fresh, frozen and short-lived', () => {
      const yaml = wf();
      expect(yaml).toContain("if: vars.SUBSTRAT_PER_BUILD_PREVIEW != ''");
      // Fresh scope per build (never rebound ⇒ the URL is immutable), clean-room rather
      // than a fork of prod, and short-TTL because the sticky preview is the one that lives.
      expect(yaml).toContain('--tag pr-${{ github.event.number }}-${{ github.run_id }} --empty --ttl 24h');
    });

    it('comments both URLs through the same generator the platform posts with', () => {
      const yaml = wf();
      // Two printf formats — with and without the per-build line — both rendered from
      // previewCommentBody(), so a CI-written and a platform-written comment cannot
      // describe the same PR differently.
      expect(yaml).toContain('BODY=$(printf \'');
      expect(yaml).toContain('"$URL" "$BUILD")');
      expect(yaml).toContain('"$URL")');
      // Regression: the bodies ride single-quoted printf format strings, so any apostrophe
      // in the prose (e.g. "PR's") closes the quote and bash dies with a syntax error — the
      // whole preview job goes red on a copy-edit.
      for (const chunk of yaml.split("BODY=$(printf '").slice(1)) {
        expect(chunk.split("'")[0]).not.toContain("'");
      }
    });

    it('threads a monorepo package directory through every build and version gate', () => {
      const base = { branch: 'main', slug: 'auth-server', cpUrl: 'https://console.example/api' };
      const yaml = deployWorkflowYaml({ ...base, path: 'demos/auth-server' });
      // Every push/preview builds the package directory, never the repo root…
      expect(yaml).toContain('push demos/auth-server --slug auth-server | tee push.out');
      expect(yaml).toContain('preview create demos/auth-server --slug auth-server --tag pr-${{ github.event.number }}');
      // …the version reads come from ITS package.json…
      expect(yaml).toContain("require('./demos/auth-server/package.json').version");
      // …and both triggers gain a paths filter so an unrelated merge does not deploy it.
      expect(yaml).toContain("- 'demos/auth-server/**'");
      // Install stays at the repo root: a workspace monorepo's lockfile lives there…
      expect(yaml).toContain('run: corepack enable && pnpm install --frozen-lockfile');
      // …and the workspace packages the vertical imports are BUILT before the push, once
      // per job and strictly between install and the push/preview: install only links a
      // sibling, whose exports point at a dist/ a fresh checkout lacks, so the first bundle
      // otherwise dies with `Could not resolve`. The cleanup job builds nothing.
      const BUILD = '- name: Build workspace dependencies';
      const [deployJob = '', previewJobs = ''] = yaml.split('\n  preview:\n');
      for (const [job, cmd] of [
        [deployJob, 'push demos/auth-server --slug auth-server | tee push.out'],
        [previewJobs, 'preview create demos/auth-server --slug auth-server --tag'],
      ] as const) {
        expect(job.split(BUILD)).toHaveLength(2);
        const install = job.indexOf('- name: Install dependencies');
        const build = job.indexOf(BUILD);
        expect(install).toBeGreaterThan(-1);
        expect(build).toBeGreaterThan(install);
        expect(job.indexOf(cmd)).toBeGreaterThan(build);
      }
      // pnpm builds the closure and not the package itself (push runs its build).
      expect(yaml).toContain('pnpm --filter "{demos/auth-server}^..." run --if-present build');
      // A single-package repo depends on published packages — nothing to build.
      expect(deployWorkflowYaml(base)).not.toContain('Build workspace dependencies');
      // The changesets gate diffs the PACKAGE's manifest against the previous commit, and
      // the tip guard reads the PACKAGE's manifest off the branch tip (#1216).
      const cs = deployWorkflowYaml({ ...base, release: 'changesets' as const, path: 'demos/auth-server' });
      expect(cs).toContain('git show HEAD^:demos/auth-server/package.json');
      expect(cs).toContain('push demos/auth-server --slug auth-server --version "$CUR" | tee push.out');
      expect(cs).toContain('"repos/$GITHUB_REPOSITORY/contents/demos/auth-server/package.json?ref=main"');
    });

    it('collapses root spellings of the package directory and refuses traversal', () => {
      const base = { branch: 'main', slug: 'hr-portal', cpUrl: 'https://console.example/api' };
      // `.`/`./`/trailing-slash spellings must not produce a file that DIFFS against the
      // pathless one — three writers regenerate this file and a spelling-only diff would
      // read as a real change.
      expect(deployWorkflowYaml({ ...base, path: './' })).toBe(deployWorkflowYaml(base));
      expect(deployWorkflowYaml({ ...base, path: 'apps/x/' })).toBe(deployWorkflowYaml({ ...base, path: 'apps/x' }));
      expect(deployWorkflowYaml({ ...base, path: './apps/x' })).toBe(deployWorkflowYaml({ ...base, path: 'apps/x' }));
      for (const bad of ['../sibling', '/abs', 'a//b', 'a/./b', 'a/../b']) {
        expect(() => deployWorkflowYaml({ ...base, path: bad })).toThrow(/repo-relative/);
      }
    });

    it('labels a PR, creating the label first and taking an existing one as it is', async () => {
      const label = { name: 'preview', color: '1f6feb', description: 'Build a Substrat preview' };
      for (const createStatus of [201, 422]) {
        const writes: Array<{ url: string; body: unknown }> = [];
        const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
          const u = String(url);
          if (u.includes('/access_tokens')) return json({ token: 'ghs_installation_token' });
          writes.push({ url: u.split('/repos/')[1]!, body: JSON.parse(String(init?.body)) });
          return json({}, u.endsWith('/labels') && !u.includes('/issues/') ? createStatus : 200);
        }) as unknown as typeof globalThis.fetch;
        expect(await labelPullRequest(cfgFor(fetchImpl), '987', 'acme-inc/hr-portal', 42, label)).toEqual({ ok: true });
        expect(writes).toEqual([
          { url: 'acme-inc/hr-portal/labels', body: label },
          { url: 'acme-inc/hr-portal/issues/42/labels', body: { labels: ['preview'] } },
        ]);
      }
      // An installation that may not write labels: a re-approve, never a retry.
      const denied = (async (url: string | URL | Request) =>
        String(url).includes('/access_tokens') ? json({ token: 't' }) : json({}, 403)) as unknown as typeof globalThis.fetch;
      expect(await labelPullRequest(cfgFor(denied), '987', 'acme-inc/hr-portal', 42, label)).toEqual({ needsPermissions: true });
    });

    it('surfaces missing App write-permissions as needsPermissions, before any write', async () => {
      // A pre-widening installation: the secrets API 403s/404s. No workflow commit happens.
      const denied = await setupRepoCi(cfgFor(fakeCiGithub({ keyStatus: 404 }).fetchImpl), '987', input);
      expect(denied).toEqual({ needsPermissions: true });
      const { writes, fetchImpl } = fakeCiGithub({ secretStatus: 403 });
      expect(await setupRepoCi(cfgFor(fetchImpl), '987', input)).toEqual({ needsPermissions: true });
      expect(writes.filter((w) => w.url.includes('/contents/'))).toHaveLength(0);
    });
  });
});
