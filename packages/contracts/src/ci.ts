/**
 * The builder's CI vocabulary: preview tag conventions, the PR sticky-comment bodies,
 * and the generated GitHub Actions workflow.
 *
 * It lives here — not in the dashboard, not in the CLI — for the same reason the deploy
 * manifest does: BOTH ends must speak the same shape. Three writers exist for the same
 * two artifacts and any drift between them is a silent bug:
 *
 * - the **dashboard's one-click CI setup** commits the workflow to a customer repo and
 *   (via `GithubRepoLinkDO`) posts the PR comment from the platform side;
 * - **`substrat init --ci github`** writes the same workflow for a builder who owns their
 *   own CI and never connected the GitHub App;
 * - the **workflow itself** posts the same comment from the CI side, as the fallback for
 *   an App installation that lacks `pull-requests: write`.
 *
 * The comment bodies are generated once here and rendered into the workflow's `printf`
 * format string, so the platform-written and CI-written comments cannot say different
 * things about the same PR. One generator, three writers, no drift.
 *
 * Pure string building — no zod, no network, no node. Safe in a worker, a CLI, and a
 * browser bundle alike.
 */

// ---------------------------------------------------------------------------
// Tag conventions
// ---------------------------------------------------------------------------

/**
 * The sticky preview tag for a PR — one long-lived fork, REBOUND on every push, so the
 * URL always serves the PR's latest code. The git analogy is a **branch ref**: a moving
 * pointer, bookmarked once. Successive pushes roll their migrations forward on the one
 * fork, which is the rehearsal that de-risks the eventual release.
 */
export const previewTag = (prNumber: number): string => `pr-${prNumber}`;

/**
 * The per-build preview tag — a FRESH scope per build, bound once and never rebound, so
 * the URL is frozen to exactly that build forever. The git analogy is a **sha**.
 *
 * A moving pointer is only safe when every build is *also* addressable immutably: "the bug
 * on the PR preview" must always de-reference to a fixed artifact. That is the whole reason
 * this tag exists alongside the sticky one.
 */
export const buildPreviewTag = (prNumber: number, runId: string | number): string =>
  `pr-${prNumber}-${runId}`;

/**
 * The prefix that matches every per-build tag of one PR, and NOTHING else — note that
 * PR 12's sticky tag (`pr-12`) does not start with PR 1's build prefix (`pr-1-`), so the
 * two numbering spaces never collide.
 */
export const buildPreviewTagPrefix = (prNumber: number): string => `pr-${prNumber}-`;

// ---------------------------------------------------------------------------
// Preview modes
// ---------------------------------------------------------------------------

/**
 * Which PRs get a preview.
 *
 * - `on-request` (the default) — only a PR carrying the {@link PREVIEW_LABEL} label does.
 *   Hosted builds are serialized per vertical (#2795), so a preview of every push to every
 *   PR queues in front of the merge that deploys prod, and every preview copies prod's data
 *   into a fork, which is billed per row written. The platform's PR comment carries a Build
 *   preview link that adds the label for you.
 * - `every-pr` — every PR push builds one, opted into explicitly.
 *
 * A workflow committed before the default moved keeps previewing every PR until it is
 * regenerated; regenerating without asking for `every-pr` commits `on-request`.
 */
export type PreviewMode = 'every-pr' | 'on-request';

export const PREVIEW_MODES = ['every-pr', 'on-request'] as const satisfies readonly PreviewMode[];

/** The PR label an `on-request` workflow previews. */
export const PREVIEW_LABEL = 'preview';

// ---------------------------------------------------------------------------
// The PR sticky comment
// ---------------------------------------------------------------------------

/**
 * The sticky-comment marker. Every writer upserts the comment that starts with this
 * string, so whichever of the platform and CI posts first, the other updates in place
 * rather than double-posting.
 */
export const PREVIEW_COMMENT_MARKER = '<!-- substrat-preview -->';

/**
 * The marker of one app's sticky comment (#2949). Two apps of one repository comment on the same
 * PR, and under one marker each overwrites the other's. An app whose workflow file is its own
 * (a second app joining a repo) names itself in the marker; the repo's first app keeps
 * {@link PREVIEW_COMMENT_MARKER}, so a comment already on a PR is still found by the workflow
 * that wrote it. The platform and the generated workflow derive it from the same fact, which
 * file the app's workflow is, so they find each other's comment. A slug is `[a-z0-9-]`, and the
 * closing ` -->` after it stops one marker being the prefix of another.
 */
export const previewCommentMarker = (app?: string): string =>
  app ? `<!-- substrat-preview:${app} -->` : PREVIEW_COMMENT_MARKER;

/**
 * The sticky comment while the preview is live.
 *
 * `build` is the per-build immutable URL and is optional: it is present only when the repo
 * opted into per-build previews (`SUBSTRAT_PER_BUILD_PREVIEW`), because a frozen scope per
 * build is a real cost that not every project wants to pay.
 *
 * NOTE: keep the prose free of apostrophes. This same text is rendered into the workflow's
 * single-quoted `printf` format string, where one apostrophe closes the quote and takes the
 * whole preview job red on what looks like a copy-edit.
 */
export function previewCommentBody(urls: { sticky: string; build?: string | null }, app?: string): string {
  const marker = previewCommentMarker(app);
  if (!urls.build) {
    return (
      `${marker}\n🔎 **Substrat preview:** ${urls.sticky}\n\n` +
      '_Runs the code in this PR against a fork of prod, and follows the PR — every push rebinds it. ' +
      'Reaped when the PR closes._'
    );
  }
  return (
    `${marker}\n🔎 **Substrat preview:** ${urls.sticky}\n📌 **This build:** ${urls.build}\n\n` +
    '_The preview URL follows the PR — every push rebinds it, so it always serves the latest code. ' +
    'The build URL is frozen to this one build and never moves. Both are reaped when the PR closes._'
  );
}

/** The sticky comment after the PR closed and the preview forks were deleted. */
export const previewReapedBody = (app?: string): string =>
  `${previewCommentMarker(app)}\n🔎 **Substrat preview:** reaped — this PR is closed and the preview forks were deleted.`;

/**
 * The sticky comment on a PR in an `on-request` repo that has no preview yet. It IS the
 * trigger: `buildUrl` is the dashboard page whose button labels the PR, which is what the
 * generated workflow's preview job waits for. The label is named too, so a reviewer who
 * prefers GitHub's own sidebar (or a repo whose App lacks the label permission) can do the
 * same thing by hand. Overwritten with {@link previewCommentBody} once the preview exists.
 *
 * Apostrophe-free like the others, though the workflow never renders this one: the
 * platform is its only writer, since only the platform knows where its page lives.
 */
export const previewRequestBody = (buildUrl: string, app?: string): string =>
  `${previewCommentMarker(app)}\n🔎 **Substrat preview:** no preview yet — this repo builds previews on request.\n\n` +
  `[**Build preview**](${buildUrl}) · or add the \`${PREVIEW_LABEL}\` label to this PR. ` +
  '_Once built, every push to this PR updates it, and it is reaped when the PR closes._';


// ---------------------------------------------------------------------------
// The generated workflow
// ---------------------------------------------------------------------------

/**
 * How a merge to the deploy branch turns into a prod release.
 *
 * - `trunk` — **every merge releases.** The push carries no `--version`, so the registry
 *   patch-bumps, and the same run then promotes prod — behind the tip guard below, so a
 *   queue that resumes out of order can never point prod at older code. The simplest thing
 *   that works, and the default the dashboard commits.
 * - `changesets` — **the repo owns the version** (`package.json`), so a merge that only
 *   lands a changeset must NOT release; only the merge that MOVES the version does. The job
 *   compares `package.json` against the previous commit and no-ops when it did not change.
 *   This is the workflow the release-train table in the docs describes.
 *
 * Both are legitimate; the platform enables workflows rather than encoding one (#509 §3).
 */
export type ReleaseMode = 'trunk' | 'changesets';

export interface DeployWorkflowOptions {
  /** The branch whose pushes deploy prod. */
  branch: string;
  /** The vertical's bare slug — the control plane forms the `<tenant>/` prefix. */
  slug: string;
  /** The control-plane API base, e.g. `https://console.substrat.net/api`. */
  cpUrl: string;
  /** Defaults to `trunk`. */
  release?: ReleaseMode;
  /**
   * The vertical's directory INSIDE the repo, for a monorepo whose package is not the
   * repo root (e.g. `demos/auth-server`). Every push/preview runs against this directory,
   * the version gates read ITS package.json, and the triggers gain a `paths:` filter so a
   * merge that never touched the package does not release it. Install still runs at the
   * repo root — a workspace repo's lockfile lives there. Omitted = the repo root, exactly
   * the file this generator always produced.
   */
  path?: string;
  /**
   * Which PRs get a preview ({@link PreviewMode}). Defaults to `on-request`, previewing only a
   * PR labelled {@link PREVIEW_LABEL}; `every-pr` previews every push to every PR.
   */
  previews?: PreviewMode;
  /**
   * The app named in the sticky comment's marker ({@link previewCommentMarker}), for a workflow that
   * is not the repo's first: two apps' comments on one PR then stay two. Absent, the repo-wide
   * marker, as every workflow written before this one carries.
   */
  commentApp?: string;
}

/**
 * Normalize a package directory to the repo-relative form the workflow embeds: no leading
 * `./`, no trailing `/`. Root spellings (``, `.`, `./`) collapse to undefined so callers
 * cannot generate a `push ./` that means the same thing as the pathless file but diffs
 * against it. Traversal is refused here — a generator shared by three writers must not
 * rely on every caller validating.
 */
export function normalizeWorkflowDir(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  const trimmed = path.replace(/^\.\//, '').replace(/\/+$/, '');
  if (trimmed === '' || trimmed === '.') return undefined;
  if (trimmed.startsWith('/') || trimmed.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(`not a repo-relative package directory: '${path}'`);
  }
  return trimmed;
}

/**
 * The `paths:` filter a monorepo package's workflow triggers on: the package itself, the
 * workflows, and the root manifest and lockfile. One list, because two readers act on it:
 * the generated file, and the platform deciding whether a PR's "No preview yet" comment can
 * lead anywhere (a PR outside these paths never starts the workflow, label or not).
 */
export const workflowPathFilters = (path: string): string[] => [
  `${path}/**`,
  '.github/workflows/**',
  'package.json',
  'pnpm-lock.yaml',
];

/**
 * Whether a changed file starts a workflow filtered to `path` — GitHub's matching for the
 * patterns {@link workflowPathFilters} writes: `dir/**` is everything under `dir/`, and a
 * pattern with no wildcard is that one file at the repo root.
 */
export function fileMatchesWorkflowPaths(file: string, path: string): boolean {
  return workflowPathFilters(path).some((pattern) =>
    pattern.endsWith('/**') ? file.startsWith(pattern.slice(0, -2)) : file === pattern,
  );
}

/** Render a comment body as a single-quoted `printf` format string (literal `\n`, `%s` holes). */
const printfFormat = (body: string): string => body.replace(/\n/g, '\\n');

/**
 * The workflow the one-click setup commits and `substrat init --ci github` writes.
 *
 * Self-contained on purpose: a committed file is read by humans, so there is no
 * reusable-workflow indirection to chase. The install step is load-bearing — `substrat
 * push`/`preview` runs the repo's OWN build (a wrangler custom build), which needs the
 * repo's devDependencies on disk. It is pnpm because the platform's build is (#2959).
 * In a monorepo (`path`) a second step builds the workspace packages the vertical imports:
 * install only *links* a sibling, and its `exports` point at a `dist/` a fresh checkout
 * does not have, so without it the very first bundle dies with `Could not resolve
 * "@scope/pkg"` — which is exactly how the first hosted push of an in-repo demo failed.
 *
 * Two behaviours are opt-in through **repository variables**, so one generated file serves
 * every project and enabling them never means regenerating it:
 *
 * - `SUBSTRAT_TEST_SCOPE_ID` — a long-lived test scope. Set it and every merge rebinds that
 *   scope to the just-built version: the "tracks main" environment, kept a CI step rather
 *   than a platform noun (a "this scope auto-tracks X" setting would be the retired
 *   dev/staging channel re-buried one layer down).
 * - `SUBSTRAT_PER_BUILD_PREVIEW` — set it to `1` and each PR push also creates a frozen,
 *   short-TTL clean-room preview whose URL names exactly that build.
 */
export function deployWorkflowYaml(opts: DeployWorkflowOptions): string {
  const { branch, slug, cpUrl } = opts;
  const release = opts.release ?? 'trunk';
  const onRequest = (opts.previews ?? 'on-request') === 'on-request';
  // The branch reaches the GitHub API inside a URL (the tip guard), and `#` and `&` are
  // legal in a git ref name but would truncate the query or the path there. Encoded per
  // segment, so the `/` a nested branch name needs stays a path separator
  // (`git/ref/heads/feat/x` addresses the ref; a literal `%2F` does not).
  const branchUrl = branch.split('/').map(encodeURIComponent).join('/');
  const cli = 'npx @substrat-run/cli';
  // The package directory: what push/preview build, whose package.json owns the version.
  const path = normalizeWorkflowDir(opts.path);
  const dir = path ?? '.';
  const pkgRef = path ? `./${path}/package.json` : './package.json';

  // A workspace package reaches its siblings through their package.json `exports`, and those
  // point at dist/ — which install links but never builds. Build the vertical's dependency
  // closure and nothing else: pnpm's `^...` selector is "the dependencies of, not the package
  // itself" (push runs ITS build), and a filtered `run` is in dependency order. Rendered only
  // for a monorepo — a single-package repo depends on published packages, which install
  // already resolved.
  const buildDeps = path
    ? `
      - name: Build workspace dependencies
        # Sibling packages resolve through their package.json exports, which point at dist/ —
        # a fresh checkout has none, and install links without building. This builds the
        # closure this package imports, in dependency order, skipping packages without a
        # build script. Delete this step if the package imports no workspace packages.
        run: pnpm --filter "{${path}}^..." run --if-present build`
    : '';

  // The gate, between the build and every push (#955).
  //
  // A push IS a release: it uploads a bundle the platform admits and serves. So everything
  // the project enforces mechanically has to hold BEFORE the upload, not in a CI job running
  // beside this one that goes red on code prod is already serving. Outside this monorepo
  // nothing else ever runs those rules — the hosted push path is the only path a customer
  // has — which is what made R2's ambient-env ban, R5, R6 and R7 advisory for every project
  // that is not this repo.
  //
  // The three names are the gates a scaffolded project ships with (`npm create substrat`
  // writes `test`, `typecheck` and `lint:boundaries`), and each runs only if THIS package
  // declares it — never the repo root, even in a monorepo. The step above builds the
  // vertical's dependency closure and nothing else, so a root script is free to need a tool
  // this job never built: falling back to the root `lint:boundaries` is how the first
  // version of this gate died, on a `packages/boundary-lint/dist` that was correctly absent.
  // A monorepo package that wants the layer rules gated declares them itself —
  // `"lint:boundaries": "substrat-boundary-lint"` beside a devDependency on
  // @substrat-run/boundary-lint, which then IS in the closure the build step covers.
  //
  // A project that declares none of the three is still pushed — this file is regenerated
  // into repos that predate the gate, and refusing there would break their deploy on an
  // upgrade — but it says so loudly instead of passing quietly.
  const pkgRelRef = path ? `${path}/package.json` : 'package.json';
  const gate = `
      - name: Gate the push (typecheck, tests, layer rules)
        # Runs the gates ${pkgRelRef} declares — a violation fails the job before anything
        # is uploaded. Add \`test\`, \`typecheck\` and \`lint:boundaries\` scripts to gate more;
        # \`lint:boundaries\` is \`substrat-boundary-lint\` from @substrat-run/boundary-lint.
        run: |
          set -euo pipefail
          declares() { node -e "const s=require(process.cwd()+'/'+process.argv[1]).scripts||{};process.exit(s[process.argv[2]]?0:1)" '${pkgRelRef}' "$1"; }
          RAN=''
          for s in typecheck test lint:boundaries; do
            if declares "$s"; then ( cd ${dir} && pnpm run "$s" ); RAN="$RAN $s"
            else echo "no '$s' script in ${pkgRelRef} — skipped"
            fi
          done
          if [ -z "$RAN" ]; then
            echo "::warning::no typecheck, test or lint:boundaries script in ${pkgRelRef} — this push is UNGATED. See https://substrat.net/guide/deploying"
          else
            echo "gates passed:$RAN"
          fi`;

  // The install block repeats across jobs (self-contained file, see above). `fetch-depth: 2`
  // is what lets the changesets release gate diff package.json against the previous commit.
  //
  // `persist-credentials: false` because nothing here speaks git over the network after the
  // checkout: the CLI pushes with SUBSTRAT_SERVICE_TOKEN and `gh` is handed GH_TOKEN
  // explicitly. Left at its default, the workflow token sits in .git/config while the job
  // installs and builds repository-controlled code, which is one dependency away from
  // being readable.
  const setup = (fetchDepth?: number): string => `      - uses: actions/checkout@v7
        with:
          persist-credentials: false${
            fetchDepth ? `\n          fetch-depth: ${fetchDepth}` : ''
          }
      - uses: actions/setup-node@v6
        with:
          # 22+: corepack resolves the latest pnpm for lockfile-only repos, and pnpm 11
          # needs Node >= 22.13 (node:sqlite).
          node-version: 22
      - name: Install dependencies
        # The platform builds with pnpm, so the repo needs a pnpm-lock.yaml at its root.
        env:
          COREPACK_ENABLE_DOWNLOAD_PROMPT: '0'
        run: corepack enable && pnpm install --frozen-lockfile${buildDeps}${gate}`;

  const cpEnv = `        env:
          SUBSTRAT_SERVICE_TOKEN: \${{ secrets.SUBSTRAT_SERVICE_TOKEN }}
          SUBSTRAT_CP_URL: ${cpUrl}`;

  // --- the release step, per mode ------------------------------------------------------
  //
  // The push and the pointer move are SPLIT (`push`, then `promote`) with a guard between
  // them, because the concurrency group below serializes the queue but does not order it:
  // a run holding an older commit can resume after a newer one already promoted, and
  // `push` patch-bumps the registry's highest version without ever reading the commit —
  // so the inversion would put OLDER code behind a HIGHER version number, invisible
  // everywhere but in deployed behaviour (#1216). The guard promotes only while this run
  // still owns the release coordinate — the branch tip in trunk mode, the version the tip
  // declares in changesets mode (a changeset-only merge moves the tip without releasing,
  // and its own run skips prod entirely, so a commit guard there would orphan a release).
  // The version is uploaded either way: findable, migrations rehearsed; only the promote
  // is skipped, loudly. The trade is deliberate: if the newer run then fails, this merge
  // landed with no promotion at all and prod holds until the next green merge — "prod
  // never goes backwards" bought at "a merge may not promote".
  //
  // The guard reads the tip through the API (gh, with the default read-only token) rather
  // than local git — the checkout dropped its credentials (`persist-credentials: false`)
  // — and it sits right before the promote, so the race window is the gap between two
  // commands rather than the length of a build.
  //
  // Both modes print the pushed version id on the `✓ pushed … version <id> …` line; the
  // promote and the test-env bind below read it back out of the captured stdout.
  // `set -euo pipefail` means a failed push fails the step rather than letting a masked
  // non-zero exit reach them. ('|| true' on the grep so an unmatched pattern reaches the
  // explicit message instead of tripping pipefail.)
  const readVid = `PUSHED=$(grep -m1 '^✓ pushed ' push.out || true)
          VID=$(printf '%s\\n' "$PUSHED" | grep -oE 'version [A-Za-z0-9]+' | head -1 | cut -d' ' -f2 || true)
          if [ -z "$VID" ]; then echo "could not read the pushed version id from:" >&2; cat push.out >&2; exit 1; fi`;
  // A listed app's upload can succeed while the version awaits staff admission (#2949).
  const skipPending = (step: string) => `if [[ "$PUSHED" == *" is pending;"* ]]; then
            echo "::notice::pushed version $VID is pending staff admission; ${step} skipped."
            exit 0
          fi`;
  const release_ = release === 'changesets'
    ? `      - name: Release (only when package.json version moved)
${cpEnv}
          GH_TOKEN: \${{ github.token }}
        run: |
          set -euo pipefail
          CUR=$(node -p "require('${pkgRef}').version")
          PREV=$(git show HEAD^:${pkgRelRef} 2>/dev/null | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).version" 2>/dev/null || echo '')
          if [ "$CUR" = "$PREV" ]; then
            echo "package.json version is still $CUR — this merge landed a changeset, not a release. Skipping prod."
            exit 0
          fi
          echo "releasing $CUR (was \${PREV:-none})"
          ${cli} push ${dir} --slug ${slug} --version "$CUR" | tee push.out
          ${readVid}
          ${skipPending('prod promotion')}
          # Promote only while $CUR is still the version the branch tip declares. Queued
          # runs resume in no guaranteed order, so the run releasing an older version can
          # get here after a newer release already promoted. The coordinate is the VERSION,
          # not the commit: a changeset-only merge moves the tip without releasing, and its
          # own run skips prod entirely — a commit check here would orphan this release.
          TIPV=$(gh api -H "Accept: application/vnd.github.raw+json" "repos/$GITHUB_REPOSITORY/contents/${pkgRelRef}?ref=${branchUrl}" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).version")
          if [ "$TIPV" != "$CUR" ]; then
            echo "::warning::${branch} now declares version $TIPV, not $CUR — pushed version $VID without promoting prod; the run releasing $TIPV owns the pointer."
            exit 0
          fi
          ${cli} promote ${slug} --version "$VID"`
    : `      - name: Release to prod
${cpEnv}
          GH_TOKEN: \${{ github.token }}
        run: |
          set -euo pipefail
          ${cli} push ${dir} --slug ${slug} | tee push.out
          ${readVid}
          ${skipPending('prod promotion')}
          # Promote only while this commit is still the branch tip. Queued runs resume in
          # no guaranteed order, so a run holding an older commit can get here after a
          # newer one already promoted — and would point prod back at old code under a
          # higher version number. The version above is uploaded either way; only the
          # pointer move is skipped, because the tip commit's own run owns it.
          TIP=$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/${branchUrl}" --jq .object.sha)
          if [ "$TIP" != "$GITHUB_SHA" ]; then
            echo "::warning::${branch} has moved past $GITHUB_SHA (tip is $TIP) — pushed version $VID without promoting prod; the tip commit's run owns the pointer."
            exit 0
          fi
          ${cli} promote ${slug} --version "$VID"`;

  // --- the "tracks main" test environment ---------------------------------------------
  //
  // Runs on EVERY merge, release or not — that is the point of a test env: it is always the
  // head of the branch, a merge ahead of prod, rehearsing each migration on accumulated data.
  // It pushes its OWN build rather than reusing the release step's, because in `changesets`
  // mode most merges produce no release at all and the test env must still move; doing it the
  // same way in both modes keeps one legible file. The label is a PRERELEASE, so this push can
  // never claim or advance the release coordinate the repo owns.
  const testEnv = `      - name: Update the test environment
        if: vars.SUBSTRAT_TEST_SCOPE_ID != ''
${cpEnv}
          # Through env, not \${{ }} inside the script: an expression is substituted into the
          # script TEXT before bash parses it, so a variable containing shell syntax would run
          # as a command — here beside a live SUBSTRAT_SERVICE_TOKEN. A repository variable is
          # set by a maintainer rather than a stranger, which lowers the odds, not the rule.
          SUBSTRAT_TEST_SCOPE_ID: \${{ vars.SUBSTRAT_TEST_SCOPE_ID }}
        run: |
          set -euo pipefail
          BASE=$(node -p "require('${pkgRef}').version")
          ${cli} push ${dir} --slug ${slug} --version "$BASE-test.\${{ github.run_number }}" | tee push.out
          ${readVid}
          ${skipPending('test scope binding')}
          ${cli} scope bind "$SUBSTRAT_TEST_SCOPE_ID" --version "$VID" --snapshot`;

  // --- the PR previews -----------------------------------------------------------------
  //
  // Sticky first (it is the URL a reviewer bookmarks and must exist even if the optional
  // per-build one fails), then the frozen per-build clean room when the repo opted in.
  //
  // What the fork copies (#3232) is the repository's to choose, in three optional variables passed
  // through only when set: unset, the preview copies prod whole, as it always has.
  const previewSteps = `      - name: Create/update the preview
${cpEnv}
          SUBSTRAT_PREVIEW_SAMPLE: \${{ vars.SUBSTRAT_PREVIEW_SAMPLE }}
          SUBSTRAT_PREVIEW_MAX_ROWS: \${{ vars.SUBSTRAT_PREVIEW_MAX_ROWS }}
          SUBSTRAT_PREVIEW_SAMPLE_OVER_CAP: \${{ vars.SUBSTRAT_PREVIEW_SAMPLE_OVER_CAP }}
        run: |
          set -euo pipefail
          ${cli} preview create ${dir} --slug ${slug} --tag pr-\${{ github.event.number }} \\
            \${SUBSTRAT_PREVIEW_SAMPLE:+--sample "$SUBSTRAT_PREVIEW_SAMPLE"} \\
            \${SUBSTRAT_PREVIEW_MAX_ROWS:+--max-rows "$SUBSTRAT_PREVIEW_MAX_ROWS"} \\
            \${SUBSTRAT_PREVIEW_SAMPLE_OVER_CAP:+--sample-over-cap "$SUBSTRAT_PREVIEW_SAMPLE_OVER_CAP"} | tee preview.out
          # Take the URL from the CLI success line (the ✓ marker) only — the push it runs
          # first also prints an https:// *deploy endpoint* we must never mistake for a preview.
          grep -F '✓ preview' preview.out | grep -oE 'https://[a-zA-Z0-9.:/_-]+' | tail -1 > preview.url || true
      - name: Create the per-build preview
        if: vars.SUBSTRAT_PER_BUILD_PREVIEW != ''
${cpEnv}
        run: |
          set -euo pipefail
          # A FRESH scope, bound once and never rebound, so this URL is frozen to this build
          # forever. Clean-room (--empty) rather than a fork: a throwaway per build should not
          # copy prod data every push. Short TTL — the sticky preview is the one that lives.
          ${cli} preview create ${dir} --slug ${slug} \\
            --tag pr-\${{ github.event.number }}-\${{ github.run_id }} --empty --ttl 24h | tee build.out
          grep -F '✓ preview' build.out | grep -oE 'https://[a-zA-Z0-9.:/_-]+' | tail -1 > build.url || true`;

  // The comment body comes from previewCommentBody() so the CI-written and platform-written
  // comments cannot diverge. Two formats: with and without the per-build line.
  const stickyOnlyFmt = printfFormat(previewCommentBody({ sticky: '%s' }, opts.commentApp));
  const withBuildFmt = printfFormat(previewCommentBody({ sticky: '%s', build: '%s' }, opts.commentApp));

  const commentStep = `      - name: Comment the preview URLs
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          set -uo pipefail
          URL=$(cat preview.url 2>/dev/null || true)
          [ -z "$URL" ] && exit 0
          BUILD=$(cat build.url 2>/dev/null || true)
          if [ -n "$BUILD" ]; then
            BODY=$(printf '${withBuildFmt}' "$URL" "$BUILD")
          else
            BODY=$(printf '${stickyOnlyFmt}' "$URL")
          fi
          REPO=\${{ github.repository }}
          PR=\${{ github.event.number }}
          ID=$(gh api "repos/$REPO/issues/$PR/comments" --jq '.[] | select(.body | startswith("${previewCommentMarker(opts.commentApp)}")) | .id' | head -1)
          if [ -n "$ID" ]; then
            gh api -X PATCH "repos/$REPO/issues/comments/$ID" -f body="$BODY" >/dev/null
          else
            gh api -X POST "repos/$REPO/issues/$PR/comments" -f body="$BODY" >/dev/null
          fi`;

  // Preview and cleanup both use the repo's Actions secret, which Dependabot PRs cannot read.
  const previewEvent = "github.event_name == 'pull_request' && github.event.pull_request.user.login != 'dependabot[bot]'";
  // GitHub queues across workflows in the repo, so each app and PR share only their own lane.
  const previewGroup = `substrat-preview-${slug}-\${{ github.event.number }}`;

  // Close ⇒ reap both forks. The per-build tag is unknown at close time (it named a run id),
  // so the sticky one is deleted by tag and the rest are left to their 24h TTL — the GC sweep
  // is the backstop the short TTL exists for.
  const cleanup = `  preview_cleanup:
    # Reap only — no repo build needed, so skip checkout/install and just run the CLI.
    if: ${previewEvent} && github.event.action == 'closed'
    runs-on: ubuntu-latest
    concurrency: ${previewGroup}
    steps:
      - uses: actions/setup-node@v6
        with:
          node-version: 22
      - name: Reap the preview
${cpEnv}
        run: ${cli} preview delete --slug ${slug} --tag pr-\${{ github.event.number }}`;

  // A nested package only deploys when a change could have affected it. The filter is
  // deliberately editable prose, not policy: a workspace package that consumes SIBLING
  // packages should add their paths, or delete the filter to deploy on every merge.
  const pathsFilter = path
    ? `
    # Only changes that can affect ${path} deploy it. If this package depends on other
    # directories of the repo (workspace packages, shared config), add their paths here —
    # or remove the filter to build on every merge.
    paths:
${workflowPathFilters(path).map((p) => `      - '${p}'`).join('\n')}`
    : '';

  // --- which PRs preview ----------------------------------------------------------------
  //
  // `on-request` adds `labeled` to the PR trigger and gates the preview job on the label, so
  // a PR nobody asked to see never takes a slot in the vertical's build queue (#2795). Two
  // conditions, both load-bearing: the label must be ON the PR (so a push to a labelled PR
  // keeps its preview current, and a push to an unlabelled one builds nothing), and a
  // `labeled` event must be THIS label (adding `bug` to a labelled PR is not a reason to
  // rebuild). There is no `unlabeled` trigger: removing the label stops updating the preview,
  // and the preview it already built stays until the PR closes (reaped) or its TTL lapses.
  // Re-adding the label rebuilds it.
  const prTypes = onRequest
    ? '[opened, synchronize, reopened, labeled, closed]'
    : '[opened, synchronize, reopened, closed]';
  const prTriggerNote = onRequest
    ? `  # Per-PR previews, on request: a PR labelled '${PREVIEW_LABEL}' gets a preview instance running the
  # PR's code against a FORK of prod on its own URL, and every push to it updates it. The
  # platform's PR comment carries a Build preview link that adds the label. Removing the label
  # stops updating the preview; closing the PR reaps it (the TTL is the GC backstop).`
    : `  # Per-PR previews: open/update a PR → a preview instance running the PR's code against a
  # FORK of prod on its own URL; close the PR → it is reaped (the TTL is the GC backstop).`;
  const previewIf = onRequest
    ? `    # Only a PR labelled '${PREVIEW_LABEL}' previews, and a \`labeled\` event only when it added that
    # label to an OPEN PR: a closed PR can still be labelled, and its preview would outlive it,
    # since only a \`closed\` event reaps. A job-level \`if:\` skips (grey, not red), so an
    # unlabelled PR reports as skipped.
    if: >-
      ${previewEvent} &&
      github.event.action != 'closed' &&
      contains(github.event.pull_request.labels.*.name, '${PREVIEW_LABEL}') &&
      (github.event.action != 'labeled' || (github.event.label.name == '${PREVIEW_LABEL}' && github.event.pull_request.state == 'open'))`
    : `    if: ${previewEvent} && github.event.action != 'closed'`;

  const releaseNote = release === 'changesets'
    ? `    # Release train: the version lives in package.json and only a version PR moves it, so a
    # merge releases ONLY when that version changed. Every merge still updates the test env.`
    : `    # Trunk-based: every merge to ${branch} releases. A private app's push lands admitted
    # and prod is self-serve, so the same run points prod at the new version.`;

  return `name: Deploy to Substrat

# Generated by Substrat (substrat init --ci github). The workflow this encodes — one prod
# channel, previews as the only non-prod environment — is documented at
# https://substrat.net/guide/environments-and-previews${
    path
      ? `\n#\n# Monorepo: this deploys the '${slug}' app from ${path}/. Dependencies still install\n# at the repo root (the workspace lockfile lives there), and the workspace packages this\n# app imports are built before every push — a sibling resolves through its dist/.`
      : ''
  }
#
# Optional repository variables (Settings → Secrets and variables → Actions → Variables):
#   SUBSTRAT_TEST_SCOPE_ID      a long-lived scope rebound to every merge (the test env)
#   SUBSTRAT_PER_BUILD_PREVIEW  set to 1 to also mint a frozen per-build preview URL per push
#   SUBSTRAT_PREVIEW_SAMPLE     copy the newest N rows of each table into a new preview, not all of prod
#   SUBSTRAT_PREVIEW_MAX_ROWS   refuse a new preview whose copy of prod would move more rows than this
#   SUBSTRAT_PREVIEW_SAMPLE_OVER_CAP  with MAX_ROWS: copy a sample of N rows per table instead of refusing${
    onRequest
      ? `\n#\n# Previews are on request: only a PR carrying the '${PREVIEW_LABEL}' label builds one. To preview\n# every PR, turn on Preview every PR where this repo is set up in the dashboard, or\n# regenerate with \`substrat init --ci github --previews every-pr --force\` (which replaces\n# this file, local edits included).`
      : ''
  }

# The default GITHUB_TOKEN, narrowed to what these jobs actually use. A repository whose
# default is read/write would otherwise hand every job below write access to issues, packages
# and the contents of the repo — none of which any of them touch. The one job that needs more
# elevates for itself: \`preview\` declares \`pull-requests: write\` to leave its comment.
permissions:
  contents: read

on:
  push:
    branches: [${branch}]${pathsFilter}
${prTriggerNote}
  pull_request:
    types: ${prTypes}${pathsFilter}

jobs:
  deploy:
${releaseNote}
    if: github.event_name == 'push'
    runs-on: ubuntu-latest
    # One promotion at a time, and every merge still gets one. Two merges landing together
    # would otherwise race, and the loser could point prod at the OLDER version — the channel
    # takes whichever push finishes last, not whichever commit is newer. Queued rather than
    # cancelled: a superseded deploy is still a version somebody has to be able to find, and
    # cancelling mid-push can leave a version uploaded but never promoted. \`queue: max\`
    # because the default (\`queue: single\`) holds ONE run pending, so a third merge arriving
    # evicts the second and that commit is never deployed at all — the same lost promotion the
    # group was added to prevent, reached from the other side. Up to 100 wait instead.
    #
    # Serialized and bounded is all of it, though — NOT ordered. GitHub queues by the time a
    # run starts waiting, and states outright that ordering is not guaranteed, so two runs can
    # still invert and leave prod running the older commit under a HIGHER version number
    # (\`push\` patch-bumps the registry's highest; it never reads the commit). The release
    # step below closes that: it promotes only while its commit still owns the release —
    # checked against the branch tip right before the pointer move — so prod stays monotonic
    # in commits whatever order the queue resumes in.
    concurrency:
      group: substrat-deploy-${slug}-prod
      queue: max
      cancel-in-progress: false
    steps:
${setup(release === 'changesets' ? 2 : undefined)}
${release_}
${testEnv}

  preview:
${previewIf}
    runs-on: ubuntu-latest
    # Never overlap a preview and cleanup for the same app and PR.
    concurrency: ${previewGroup}
    permissions:
      contents: read
      pull-requests: write
    steps:
${setup()}
${previewSteps}
${commentStep}

${cleanup}
`;
}
