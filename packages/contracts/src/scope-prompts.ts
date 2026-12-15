import { z } from 'zod';
import { verticalSlug } from './ids.js';

// K-58 step 6 (#3374; owner decision 2026-12-11): how code that starts in a Durable Object asks the
// control plane to drain a scope, without the credential every app shares.
//
// A scope's wake, the scope sweeper and the delivery broker each ask for a drain
// (`/internal/drain-scope`). Such a call starts in a Durable Object, so it never passes the dispatch
// namespace's egress worker and no dispatch proves who makes it. The uploader gives each script a
// SERVICE BINDING to the control plane's `ScopePrompts` entrypoint and writes the app into the
// binding's `props`, which only an upload can set: whatever the script sends, it cannot name another
// app. The entrypoint answers the same request the route does, for a scope of that app alone.
//
// `props` prove the APP, not the install. One upload serves every tenant that installed it, so the
// tenant and the scope are the script's claim, held to the directory's record. The most a hostile app
// can do with it is hurry the drain of its own installs: the intents run are the scope's own, through
// the scope's one drain object, as the sweep would run them. The names both ends spell are in
// `wire-headers.ts`, which the platform's supplied sweeper reaches without this package behind it.

/** What the uploader writes into the binding's `props`, from the upload's own reserved app binding. */
export const scopePromptsProps = z.object({ app: verticalSlug }).strict();
export type ScopePromptsProps = z.infer<typeof scopePromptsProps>;
