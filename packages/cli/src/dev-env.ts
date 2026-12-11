/** The variables a local run hands its processes. Imports nothing: a preload reads it in every process of a dev script. */

/** What `substrat dev` hands `dev-egress-preload.ts`: the project's directory and its declared outbound, as JSON. */
export const DEV_EGRESS_ENV = 'SUBSTRAT_DEV_EGRESS';

/** `1` when the app may call any host in this run (`--any-outbound`); a `substrat serve` the dev script starts reads it. */
export const ANY_OUTBOUND_ENV = 'SUBSTRAT_DEV_ANY_OUTBOUND';
