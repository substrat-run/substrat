/** Runs as an unprivileged user inside a fresh build container; no platform credentials. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { buildRelease, readVerticalMeta } from '@substrat-run/cli/dist/push.js';
import { CannotRun } from '@substrat-run/cli/dist/changeset.js';
import { checkSurface, committedRevision, formatSurfaceReport, surfaceRefusal } from '@substrat-run/cli/dist/surface.js';
import { entryVerdict } from '@substrat-run/cli/dist/entry.js';
import { clientVerdict } from '@substrat-run/cli/dist/client.js';
import { sourceBuildRequest } from '@substrat-run/contracts';
import { writeRelease } from './release-write.js';
import { SURFACE_REFUSAL_PATH, SURFACE_REFUSED_EXIT } from './surface-refusal.js';
import { dependencyBuildArgs } from './workspace-build.js';

const input = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as {
  root: string; slug: string; request: unknown; scopeFacets?: boolean; routesFacets?: boolean; platformHost?: boolean; platformSettings?: Record<string, string>;
};
const request = sourceBuildRequest.parse(input.request);
const dir = resolve(input.root);
const meta = readVerticalMeta(dir);
// The dependencies of the vertical AND of its app member are built, or the declared build meets a
// cold `dist` (workspace-build.ts).
if (existsSync('/build/source/pnpm-workspace.yaml')) {
  execFileSync('pnpm', dependencyBuildArgs('/build/source', dir), { cwd: '/build/source', stdio: 'inherit' });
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
// D-76 for the worker entry (#3525): a project that declares `substrat.entry` has the committed
// entry re-emitted by the model-emit it pins and compared the same way, so a release `substrat
// push` uploads and one the studio builds are held alike, whatever checked it before. A project
// declaring none is not judged: a hand-written entry is still a release the platform builds.
// A supervised entry (#3466) is built only when the builder's switch says the plane ships its facet, and an
// entry whose routes run in their facet, or that runs on the platform's own host, only when its own does
// (RFC §6.4). Whatever this says, the control plane judges the upload again behind its own switches.
const entry = await entryVerdict(dir, committedRevision(dir), {
  scopeFacets: input.scopeFacets === true, routesFacets: input.routesFacets === true, platformHost: input.platformHost === true,
  ...(input.platformSettings && typeof input.platformSettings === 'object' ? { platformSettings: input.platformSettings } : {}),
});
if (entry) console.log(entry.line);
if (entry?.refusal) refusal = refusal ? `${refusal} ${entry.refusal}` : entry.refusal;
// D-95 for the browser client: an app that declares `substrat.client` has the committed client
// re-emitted by the model-emit it pins and compared the same way. One declaring none is not judged.
const client = await clientVerdict(dir, committedRevision(dir));
if (client) console.log(client.line);
if (client?.refusal) refusal = refusal ? `${refusal} ${client.refusal}` : client.refusal;
if (refusal) {
  console.error(refusal);
  writeFileSync(SURFACE_REFUSAL_PATH, refusal);
  process.exit(SURFACE_REFUSED_EXIT);
}
const result = await buildRelease({
  ...meta, dir, slug: input.slug, version: request.version, name: request.name ?? meta.name,
  tenant: undefined, controlPlaneUrl: 'https://build.invalid', authHeader: {},
  allowUnservedUi: request.allowUnservedUi, allowUnsweptSchedules: request.allowUnsweptSchedules,
  requireDataLossCheck: request.requireDataLossCheck, measureStartup: true,
});
await writeRelease(result.form, result.dataLoss, process.argv[3]!, result.startupHeapMB);
