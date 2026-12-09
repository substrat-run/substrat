/**
 * `@substrat-run/connector-bolagsverket` — validates a Swedish organisation number against
 * Bolagsverket's free value-datasets API (EU high-value datasets).
 *
 * Host code, never module code: module code reaches a connector as a capability and never
 * calls `fetch`. The credential is the tenant's own, pasted and sealed in a per-tenant
 * connection. The control plane calls it over the one call contract (`remote.ts`'s
 * `runBolagsverketCall`), handed one connection per call and never the platform.
 */
export {
  BOLAGSVERKET_CONNECTION_GRANTS,
  BOLAGSVERKET_PROVIDER,
  bolagsverketCredentialSummary,
  probeBolagsverketConnection,
  probeBolagsverketSecret,
  sweepBolagsverket,
  type BolagsverketConnectorOptions,
  type BolagsverketProbeOptions,
} from './connector.js';
export {
  BOLAGSVERKET_LOOKUP_OUTCOMES,
  BOLAGSVERKET_LOOKUP_REQUESTED,
  bolagsverketLookupLanding,
  bolagsverketLookupRequested,
  declareBolagsverketConnector,
  dispatchBolagsverketLookup,
  type BolagsverketDispatchOptions,
  type BolagsverketRoutingHost,
  type BolagsverketLookupLanding,
  type BolagsverketLookupRequested,
} from './dispatch.js';
export { BolagsverketApi, type BolagsverketApiOptions } from './api.js';
export {
  BOLAGSVERKET_SCRIPT_ROLES,
  bolagsverketCallConfig,
  bolagsverketConfigOf,
  bolagsverketEgressHosts,
  runBolagsverketCall,
  serveBolagsverketCall,
  type BolagsverketCallDeps,
  type BolagsverketScopeDoor,
  type ScriptAnswer,
  type ScriptCallAnswer,
} from './remote.js';
export {
  BOLAGSVERKET_ENVIRONMENTS,
  BOLAGSVERKET_READ_SCOPE,
  BOLAGSVERKET_SCOPES,
  bolagsverketCredential,
  resolveEndpoints,
  type BolagsverketConfig,
  type BolagsverketCredential,
  type BolagsverketEndpoints,
  type BolagsverketEnvironment,
} from './config.js';
export { BolagsverketError, type BolagsverketErrorCode } from './errors.js';
export {
  ORGANISATION_STATUSES,
  organisationValidation,
  type OrganisationStatus,
  type OrganisationValidation,
} from './organisation.js';
export { parseOrgnr, type Orgnr, type OrgnrParse, type OrgnrRefusal } from './orgnr.js';
export { RATE_LIMIT_REQUESTS, RATE_LIMIT_WINDOW_MS } from './throttle.js';
export { bolagsverketCredentialHosts } from './credential-hosts.js';
