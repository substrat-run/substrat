/**
 * Manyfold's OpenAPI document — derived, not authored.
 *
 * `apiCatalogFrom` reads the summaries, the input/output schemas and the `http` binding off the
 * declared operations (`spec/model.ts`), so the document and the routes cannot disagree: they
 * are the same objects. What is written here is only what a declaration does not carry — the
 * tag and the prose. Served live at `/openapi.json` by the generated entry, rendered at
 * `/api/docs`, and checked in as `openapi.json` by `pnpm lint:api` (--check in CI).
 *
 * Entry bodies are `unknown` at this boundary by design: their real schema is the CONTENT
 * TYPE's — data-defined, versioned, validated inside the operation by buildBodySchema.
 * `manyfold/list-types` is where a client discovers it.
 */
import { apiCatalogFrom, buildOpenApiDocument } from '@substrat-run/contracts';
import { manyfoldOperations } from '../spec/model.js';
import { manyfoldManifest } from './manifest.js';
import { oldPathDocs } from './old-paths.js';

// `request-site` and `archive-site` declare no `http`: the app reaches them through `/api/sites`
// (`entry-routes.ts`), which answers 202 for a platform intent. Left in, the document would
// describe a path nothing serves.
const { 'manyfold/request-site': _request, 'manyfold/archive-site': _archive, ...served } = manyfoldOperations;

const PROSE = {
  'manyfold/create-entry': { tag: 'Authoring', description: 'Requires `content:author`. `body` is validated against the content type’s own field schema.' },
  'manyfold/save-draft': { tag: 'Authoring', description: 'Requires `content:author`. Only `draft` or `unpublished` entries take new revisions.' },
  'manyfold/restore-revision': { tag: 'Authoring', description: 'Requires `content:author`.' },
  'manyfold/submit-for-review': { tag: 'Lifecycle', description: 'Requires `content:author`. The state machine cannot skip: draft → in_review.' },
  'manyfold/approve': { tag: 'Lifecycle', description: 'Requires `content:review`.' },
  'manyfold/reject': { tag: 'Lifecycle', description: 'Requires `content:review`.' },
  'manyfold/publish': { tag: 'Lifecycle', description: 'Requires `content:publish`. A frozen revision is immutable; later edits are new revisions.' },
  'manyfold/unpublish': { tag: 'Lifecycle', description: 'Requires `content:publish`.' },
  'manyfold/archive': { tag: 'Lifecycle', description: 'Requires `content:publish`.' },
  'manyfold/list-entries': { tag: 'Read', description: 'Requires `content:read`.' },
  'manyfold/review-queue': { tag: 'Read', description: 'Requires `content:review`.' },
  'manyfold/get-entry': { tag: 'Read', description: 'Requires `content:read`.' },
  'manyfold/list-types': { tag: 'Modelling', description: 'Requires `content:read`. This is where a client discovers what an entry `body` must look like.' },
  'manyfold/save-type': { tag: 'Modelling', description: 'Requires `content:admin`.' },
  'manyfold/delete-type': { tag: 'Modelling', description: 'Requires `content:admin`.' },
  'manyfold/deliver': { tag: 'Delivery', description: 'Requires `content:read`. Only published, frozen content — an unpublished reference comes back as an explicit unresolved marker.' },
  'manyfold/list-delivery': { tag: 'Delivery', description: 'Requires `content:read`.' },
  'manyfold/whoami': { tag: 'Read', description: 'Requires `content:read`. The kernel still enforces the real permission on every operation regardless.' },
  'manyfold/timeline': { tag: 'Read', description: 'Requires `content:read`.' },
};

export const API = apiCatalogFrom(served, PROSE);

/** The same operations at the paths served before they were bound to REST routes (`old-paths.ts`). */
const OLD_API = apiCatalogFrom(oldPathDocs, {
  ...PROSE,
  'manyfold/request-site': { tag: 'Sites', description: 'Requires `content:manage-sites`. Enqueues a platform intent the control plane drains.' },
  'manyfold/archive-site': { tag: 'Sites', description: 'Requires `content:manage-sites`. Enqueues a platform intent the control plane drains.' },
});

const INFO = {
  title: 'Manyfold CMS API',
  version: manyfoldManifest.version,
  description:
    'The Manyfold demo vertical — a multi-scope headless CMS (draft→review→publish lifecycle, append-only revisions, freeze-on-publish, data-defined content types) on the Substrat kernel. Every operation checks a permission for the calling principal.',
};

const current = buildOpenApiDocument(INFO, API);

/**
 * The OpenAPI 3.1 document — deterministic, versioned by the module manifest. An old path and its
 * REST path are one operation, so the two carry the same `operationId`: a client generated from
 * either release names its methods alike.
 */
export const API_DOCUMENT = {
  ...current,
  paths: { ...(current.paths as object), ...(buildOpenApiDocument(INFO, OLD_API).paths as object) },
};
