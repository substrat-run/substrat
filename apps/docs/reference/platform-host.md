# @substrat-run/platform-host

The platform's own host for an app version whose scopes and routes all run in their facets. It is
the entry [`substrat entry`](/reference/cli#entry) renders for such an app, written once as a function
that reads the app's declarations as data, and published prebuilt, so a release can carry the
platform's code as its main module in place of code the app supplied.

You do not import it in an app's code. It exists so that the script an app's version runs in can
hold platform code alone: the app's scopes run in their scope facets and its routes in the routes
facet, and the one thing left in the script is this host, reading the app's declarations.

## What it is

- **`definePlatformHost(data)`**, the declared entry as one function. `data` is one JSON value
  (`platformHostData` in [`@substrat-run/contracts`](/reference/contracts)): the app's module
  declarations, its operations and document, its door options and world, and the entry declaration's
  facts (owner role, sign-up, services). It is made by model-emit's `platformHostDataOf` from the same
  declaration `renderEntry` renders, and refused for any entry whose scopes or routes do not all run in
  their facets. The host builds the scope supervisor, the sweeper, the identity directory, the routes
  handles and the app at run time, and answers as the rendered entry does.
- **`dist/platform-host.js`**, the same host as one self-contained worker module (`build-host.mjs`,
  bundled with esbuild at an exact version, deterministic: the same sources give the same bytes, and the
  first line names the version, so each release is its own digest). It imports only
  `cloudflare:workers` and its data, a text module named `substrat-platform-host-data.txt` beside it,
  which the release supplies. The package exports it as `@substrat-run/platform-host/platform-host.js`.

## Trusted by its digest

The platform knows a build of the host only by the sha256 of `dist/platform-host.js`. Every build it
has published is a row in `PLATFORM_HOST_BUILDS` (contracts, `./platform-host-builds`, importing
nothing), in one of two states:

| State | Meaning |
|---|---|
| `trusted` | A build the platform published and stands behind. |
| `revoked` | A build withdrawn after a hole was found in it, with the date and the reason. It is never trusted again. |

`platformHostBuildState(digest)` answers `trusted`, `revoked`, or `unknown` for a digest with no row.
Only a trusted build may carry what the platform gives a release that runs no app code, and the
state is read again where that is used, so a revocation reaches a release that is already deployed.

The egress gate also has a lowest version, `EGRESS_GATE_HOST_FLOOR`: `gateHostState(digest)` answers `too-old`
for a trusted build before it, and the gate sends nothing for a release on one. Push the app again on a newer host.

A row is recorded when a version is cut (`pnpm version-packages`), and never changed afterwards except
from `trusted` to `revoked`. `pnpm lint:platform-host-builds` holds that against the base branch and,
after a release, holds each row to the bytes npm serves for its version.

## Running an app on it

An app opts in in its `package.json`, beside every scope, its delivery broker and its routes in their facets:

```json
"substrat": {
  "entry": { "scopes": "supervised", "broker": "supervised", "routes": "src/routes.ts", "routesFacet": true, "platformHost": true }
}
```

with `@substrat-run/platform-host` among its dependencies. `substrat entry` then also makes the host's data
from the same declaration, with the model-emit the app pins, and refuses the field anywhere else. `substrat
push` ships, in place of the app's worker build, the host the app pins as the release's main module
(`substrat-platform-host.js`) and that data (`substrat-platform-host-data.txt`), beside the three facets, and
says whether the platform knows the build. It ships them only to a control plane that lists `platform-host`
among its features.

The control plane takes such a release only behind a switch of its own, off by default, and refuses one
that carries any script of its own beside the host, whose data is missing or of another version, whose
scopes or routes are not in their facets, or that does not declare its delivery broker.
Set `substrat.entry.broker` to `"supervised"`, run `substrat entry`, and push again.

## Versions

The package is in the `fixed` group, so it is released with every kernel release, and an app pins it
at its kernel's version.
