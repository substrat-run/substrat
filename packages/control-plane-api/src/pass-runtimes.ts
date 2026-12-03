/**
 * D-85 (#3752): the image each container-pass runtime runs, pinned by digest. Not generated: a person
 * builds the runtime (`packages/adapter-cloudflare/pass-runtimes/<runtime>/Dockerfile`), pushes it to
 * each account's registry with `node tools/pass-runtimes.mjs --push`, and pastes the line the tool
 * prints here, so a runtime changes only in a reviewed diff.
 *
 * `node24` is absent on purpose: it runs on Cloudflare's managed `cloudflare/debian-trixie` (Node 24),
 * which needs no registry image. A runtime absent here and not managed cannot start, and its pass
 * fails on its record saying so.
 *
 * The same digest names the same image in every account's registry, so only `<repository>@<digest>` is
 * pinned and the account is the uploader's own (`passRuntimeImagesIn`).
 */
export const PASS_RUNTIME_IMAGES: Readonly<Record<string, string>> = {
  'node24-ffmpeg': 'substrat-pass-node24-ffmpeg@sha256:fb009ae26093cd84c057b8b7969db7494503f815750d2bf961df623a8454f776',
};

/** The pinned runtimes as one account's registry names them, for the uploader's `passImages`. */
export function passRuntimeImagesIn(accountId: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(PASS_RUNTIME_IMAGES).map(([runtime, image]) => [runtime, `registry.cloudflare.com/${accountId}/${image}`]),
  );
}
