/**
 * #3472: a stream schema's identity — the first 16 hex of the sha256 of the generated schema file's
 * exact text, as `sha256:<16 hex>`. One function for the two places that must agree on it:
 * `tools/lake-schema-emit.mjs` writes it into the control plane's build
 * (`packages/control-plane-api/src/broker-delivery-stream.generated.ts`), and `scripts/lake-provision.mjs`
 * prints it beside a stream it has just checked against that same file. A bind setting naming a
 * stream carries the identity it was provisioned with, so a stream made from an older schema is
 * refused rather than sent rows it will not take.
 *
 * The file's text, not a re-serialisation of its JSON: the file is already the emitter's canonical
 * output, and `lint:lake-schema --check` holds it byte for byte.
 */
import { createHash } from 'node:crypto';

export function streamSchemaIdentity(schemaText) {
  return `sha256:${createHash('sha256').update(schemaText, 'utf8').digest('hex').slice(0, 16)}`;
}
