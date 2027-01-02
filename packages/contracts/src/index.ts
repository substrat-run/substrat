/**
 * The Zod instance these schemas were built with.
 *
 * Import `z` FROM HERE, not from 'zod', whenever you compose a contracts schema
 * into your own — `z.object({ facility: entityRef, unitPrice: money })` is the
 * pattern the engines themselves use, and it is what "parse, don't trust" asks
 * of every operation input.
 *
 * Zod schemas do not compose across copies or majors: the mix fails at RUNTIME
 * with `Invalid element at key "…": expected a Zod schema`, an error that points
 * nowhere near the cause. We are on Zod 4, which is what `pnpm add zod` gives
 * you today — so the trap is currently dormant, not gone. It re-arms the day Zod
 * 5 ships, and it bit us once already (the packages were Zod 3 while the docs
 * told users to install the then-current Zod 4).
 *
 * Importing `z` from here means the consumer never installs zod at all, so the
 * versions cannot diverge no matter what the registry's `latest` becomes.
 */
export { z } from 'zod';

export * from './ids.js';
export * from './registry.js';
// D-84, D-89: does an offered contract's shape fit a use (app-contracts.md §4).
export * from './contract-shape.js';
export * from './schema-shape.js';
// D-84, D-89: the contracts an app defines, offers and uses, as model.json carries them.
export * from './app-contracts.js';
export * from './release-version.js';
export * from './request-trace.js';
export * from './trace-sink.js';
export * from './script-names.js';
// The base64url helpers stay on the ./scope-store-envelope subpath, not the root.
export {
  SCOPE_STORE_ACTOR_HEADER,
  SCOPE_STORE_ENVELOPE_VERSION,
  SCOPE_STORE_ENVELOPE_WINDOW_SECONDS,
  SCOPE_STORE_ENVELOPE_HEADER,
  SCOPE_STORE_SIGNATURE_HEADER,
  ScopeStoreKeyError,
  canonicalScopeStoreEnvelope,
  issueScopeStoreEnvelope,
  parseScopeStoreEnvelope,
  parseScopeStorePublicKeys,
  scopeStorePublicKeysFrom,
  scopeStoreActorAdmits,
  scopeStoreBodyDigest,
  scopeStoreEnvelopeAdmits,
  scopeStoreEnvelopeFresh,
  STORE_STAGE_MAX_AGE_MS,
  STORE_CALL_MAX_BYTES,
  STORE_DUMP_PAGE_MAX_BYTES,
  STORE_FENCE_DRAINING_CODE,
  STORE_FENCED_CODE,
  scopeStoreBodyBytes,
  scopeStoreKeyId,
  verifyScopeStoreCall,
  verifyScopeStoreEnvelope,
  type IssuedScopeStoreEnvelope,
  type ScopeStoreActor,
  type ScopeStoreAudience,
  type ScopeStoreCallVerdict,
  type ScopeStoreEnvelope,
  type ScopeStorePublicKeys,
  type ScopeStoreRefusal,
} from './scope-store-envelope.js';
export * from './scope-store-transport.js';
export {
  STORE_ACTOR_KEY_MIN_BYTES,
  STORE_ACTOR_KEYS_MAX,
  STORE_SESSION_OTHER_ACTOR_CODE,
  STORE_SESSION_OTHER_ACTOR_STATUS,
  StoreActorKeyError,
  storeActorKeyId,
  storeActorKeysFrom,
  storePersonActor,
  storePersonActors,
  storeSessionActorVerdict,
  type StoreSessionVerdict,
} from './store-actor.js';
export * from './scope-store-proof.js';
export * from './routing.js';
export * from './fleet-region.js';
export * from './fleet-directory.js';
export * from './region-node-deny.js';
export * from './invocation-record.js';
export * from './wire-headers.js';
export * from './wire-rollout.js';
export * from './hostnames.js';
export * from './tenancy.js';
export * from './introspection.js';
export * from './dump-cells.js';
export * from './sql-tokens.js';
export * from './runtime-tables.js';
export * from './sql-in-list.js';
export * from './csv.js';
export * from './lifecycle-flow.js';
export * from './operation-series.js';
export * from './pagination.js';
export * from './concurrency.js';
export * from './idempotency.js';
export * from './connections.js';
export * from './connection-landing.js';
export * from './vertical-connector.js';
export * from './connector-oauth.js';
export * from './connector-call-limits.js';
export * from './connector-webhook.js';
export * from './credential-binding.js';
export * from './credential-injection.js';
export * from './egress-gate.js';
export * from './egress-policy.js';
export * from './egress-deny.js';
export * from './typed-host.js';
export * from './outbound-refusal.js';
export * from './connector-call-target.js';
export * from './connector-send-nonce.js';
export * from './connector-landing-door.js';
export * from './connector-call-frame.js';
export * from './outside-connector-release.js';
export * from './connection-health.js';
export * from './connection-person-wait.js';
export * from './connector-state-limit.js';
export * from './control-plane.js';
export * from './lake.js';
export * from './trace.js';
export * from './findings.js';
export * from './failing-syncs.js';
export * from './support-grants.js';
export * from './permission.js';
// #2762: the id half of a tuple ref, which the kernel holds a noted transition's record to.
export { OBJECT_ID } from './object-ref.js';
export * from './impersonation.js';
export * from './events.js';
export * from './vertical-events.js';
export * from './capability.js';
export * from './peer.js';
export * from './peer-transport.js';
export * from './broker-relay.js';
export * from './issuer-mail-broker.js';
export * from './lake-sealer.js';
export * from './supervisor-relay.js';
export * from './supervisor-signed-relay.js';
export * from './scope-facet-move.js';
// D-84: what a plugin's release carries so that it can run inside its host app.
export * from './plugin-inside.js';
export * from './unbound-installs.js';
export * from './facet-usage.js';
export * from './broker-dead-letters.js';
export * from './broker-queue.js';
export * from './edge-headers.js';
export * from './relay-caller.js';
export * from './errors.js';
export * from './rate-limit.js';
export * from './platform-request.js';
export * from './broker-peer-wire.js';
export * from './declared-wait.js';
export * from './denial.js';
export * from './refusal.js';
export * from './manifest.js';
export * from './openapi.js';
export * from './deploy.js';
export * from './dev-recording.js';
export * from './peer-recording.js';
export * from './reserved-keys.js';
export * from './delegation-surface.js';
export * from './scope-types.js';
export * from './entitlement-namespace.js';
export * from './payer-standing.js';
export * from './migration-diff.js';
export * from './promotion-judgement.js';
export * from './review-text.js';
export * from './registry-diff.js';
export * from './ci.js';
export * from './money.js';
export * from './attachments.js';
export * from './file-source.js';
export * from './source-item.js';
export * from './source-upload.js';
export * from './source-bind-options.js';
export * from './sigv4.js';
export * from './commerce-source.js';
export * from './calendar-source.js';
export * from './payment-source.js';
export * from './mail-in.js';
export * from './kernel-events.js';
export * from './email-intent.js';
export * from './logout-intent.js';
export * from './platform-request-view.js';
export * from './outbox-mail.js';
export * from './dev-node.js';
export * from './connect-intent.js';
export * from './relay-intents.js';
export * from './peer-call-outcome.js';
export * from './entity-state.js';
export * from './job-run.js';
export * from './public-read.js';
export * from './public-read-line.js';
export * from './pass-public-reads.js';
export * from './scope-prompts.js';
export * from './entity-stamps.js';
export * from './subject-erasure.js';
export * from './subject-access.js';
export * from './model.js';
export * from './operations.js';
export * from './auth-routes.js';
export * from './lifecycle.js';
export * from './client-context.js';
export * from './routed-geo.js';
export * from './model-usage.js';
export * from './markup.js';
export * from './platform-usage.js';
export * from './billing-allowance.js';
export * from './container-labels.js';
export * from './seam.js';
export * from './signals.js';
export * from './mcp.js';
export * from './api-resource.js';
export * from './mcp-image.js';
export * from './mcp-line.js';
export * from './auth-delivery.js';
export * from './places.js';
export * from './delegations.js';
export * from './social-relay.js';
export * from './preview-client.js';
export * from './issuer-rewind.js';
export * from './machine-client.js';
export * from './managed-client.js';
export * from './seeded-preview.js';
export * from './copy-service-accounts.js';
export * from './environments.js';
export * from './client-redirects.js';
export * from './source-build.js';
export * from './changes.js';
export * from './builder-turns.js';
export * from './people.js';
export * from './studio-builder.js';
export * from './app-install.js';
export * from './dependencies.js';
export * from './provision-reconcile.js';
// 25d A (scope-facets.md §9): the data the platform's own host serves an app version from.
export * from './platform-host-data.js';
// RFC §6.4: the platform host builds the platform trusts, by digest (also at the zod-free ./platform-host-builds subpath).
export * from './platform-host-builds.js';
export * from './install-review-sources.js';
