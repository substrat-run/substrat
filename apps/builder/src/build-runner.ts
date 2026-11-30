/** Runs as an unprivileged user inside a fresh build container; no platform credentials. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { buildRelease, readVerticalMeta } from '@substrat-run/cli/dist/push.js';
import { CannotRun } from '@substrat-run/cli/dist/changeset.js';
import { checkSurface, committedRevision, formatSurfaceReport, surfaceRefusal } from '@substrat-run/cli/dist/surface.js';
import { sourceBuildRequest } from '@substrat-run/contracts';
import { writeRelease } from './release-write.js';
import { SURFACE_REFUSAL_PATH, SURFACE_REFUSED_EXIT } from './surface-refusal.js';

const input = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as { root: string; slug: string; request: unknown };
const request = sourceBuildRequest.parse(input.request);
const dir = resolve(input.root);
const meta = readVerticalMeta(dir);
if (existsSync('/build/source/pnpm-workspace.yaml')) {
  const pkg = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8')) as { name: string };
  execFileSync('pnpm', ['--filter', `${pkg.name}^...`, '--if-present', 'run', 'build'], { cwd: '/build/source', stdio: 'inherit' });
}
// D-76: the reviewed surface, re-emitted from the revision's own source and compared byte for
// byte, before buildRelease generates anything of the platform's beside it. After the workspace
// dependencies are built, because the vertical's modules import them; that build changes none
// of the vertical's files, and the comparison reads the committed blobs regardless.
let refusal: string | null;
try {
  const report = await checkSurface(dir, committedRevision(dir));
  console.log(formatSurfaceReport(report));
  refusal = surfaceRefusal(report);
} catch (error) {
  if (!(error instanceof CannotRun)) throw error;
  refusal = `the release's reviewed surface cannot be re-emitted from its source (D-76): ${error.message} Run \`substrat surface --check\` in the vertical's directory to see the same.`;
}
if (refusal) {
  console.error(refusal);
  writeFileSync(SURFACE_REFUSAL_PATH, refusal);
  process.exit(SURFACE_REFUSED_EXIT);
}
const result = await buildRelease({
  ...meta, dir, slug: input.slug, version: request.version, name: request.name ?? meta.name,
  tenant: undefined, controlPlaneUrl: 'https://build.invalid', authHeader: {},
  allowUnservedUi: request.allowUnservedUi, allowUnsweptSchedules: request.allowUnsweptSchedules,
  requireDataLossCheck: request.requireDataLossCheck,
});
await writeRelease(result.form, result.dataLoss, process.argv[3]!);
