import { z } from 'zod';
import { CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS } from './connector-call-limits.js';
import { instant } from './ids.js';

/**
 * #4806: the webhook an app-defined connector's provider calls (docs/architecture/vertical-connectors.md
 * §6.5). The app declares which scheme its provider signs with and which of its credential fields holds
 * the signing secret; the platform holds that secret, verifies every call before anything of the app's
 * runs, and hands the app only what it verified. The same verification serves a first-party connector
 * whose provider signs the same way (#3565), so there is one mechanism, not two.
 *
 * - `github`: `X-Hub-Signature-256: sha256=<hex>`, an HMAC-SHA256 of the raw body. GitHub signs no time
 *   and no delivery id, so a delivery is remembered by its signature, and its age is bounded by the replay window alone ({@link CONNECTOR_WEBHOOK_REPLAY_WINDOW_SECONDS}).
 * - `slack-v0`: `X-Slack-Signature: v0=<hex>` over `v0:<X-Slack-Request-Timestamp>:<body>`, a timestamp
 *   at most {@link CONNECTOR_WEBHOOK_MAX_AGE_SECONDS} from the platform's clock. Slack's `url_verification`
 *   challenge is answered by the platform, after the signature, and never reaches the app.
 */
export const CONNECTOR_WEBHOOK_SCHEMES = ['github', 'slack-v0'] as const;
export const connectorWebhookScheme = z.enum(CONNECTOR_WEBHOOK_SCHEMES);
export type ConnectorWebhookScheme = z.infer<typeof connectorWebhookScheme>;

/**
 * What a connector declares: the scheme, and the credential field the signing secret is typed into. That
 * field is secret, required, sent nowhere (`sentTo: { hosts: [] }`) and never injected, and the platform
 * withholds it from the connector's code on every call (`credentialForCode`), so only the platform reads it.
 */
export const connectorWebhookDeclaration = z
  .object({
    scheme: connectorWebhookScheme,
    secretField: z.string().max(64).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'a field key is an identifier'),
  })
  .strict();
export type ConnectorWebhookDeclaration = z.infer<typeof connectorWebhookDeclaration>;

/** The largest body the platform reads; a larger call is refused before it is read, and the sweep covers it. */
export const CONNECTOR_WEBHOOK_MAX_BODY_BYTES = 1024 * 1024;
/** How far a signed timestamp may be from the platform's clock, either way (Slack's own rule). */
export const CONNECTOR_WEBHOOK_MAX_AGE_SECONDS = 300;
/**
 * How long a verified delivery is remembered, so the same delivery again is answered without running
 * anything. A delivery is remembered by its signature, so by the signed bytes, never by an unsigned header.
 * A scheme that signs a time needs no longer than the age bound plus skew. One that signs none (GitHub) is
 * held a day: the same signed body after that runs again, as a duplicate the connector's idempotent
 * landing already absorbs (delivery is at least once).
 */
export const CONNECTOR_WEBHOOK_REPLAY_WINDOW_SECONDS: Readonly<Record<ConnectorWebhookScheme, number>> = {
  github: 24 * 60 * 60,
  'slack-v0': 2 * CONNECTOR_WEBHOOK_MAX_AGE_SECONDS,
};
/**
 * Ids one connection remembers. One row holds them all (`VERTICAL_CONNECTOR_WEBHOOK_SEEN_KEY`), so the
 * memory never grows with time; past the cap the oldest is forgotten first.
 */
export const CONNECTOR_WEBHOOK_SEEN_MAX = 500;
/** The connector-state row of remembered delivery ids: the platform's alone; no call carries it. */
export const VERTICAL_CONNECTOR_WEBHOOK_SEEN_KEY = 'vc:webhook:seen';
/**
 * The kinds of failed delivery one connection remembers as filed for staff; past the cap the oldest is
 * forgotten first. Above the scopes one call carries ({@link CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS}), so
 * all of them failing alike fit: a lower cap would forget one that still fails, and file it again.
 */
export const CONNECTOR_WEBHOOK_FILED_MAX = CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS + 20;
/**
 * One failure already filed: its scope (`*` for the whole call), its status, type and code, and when.
 * `cleared` once a later delivery worked there. In the same value as the ids, which every delivery reads
 * and writes before it runs, so knowing that nothing stands costs a delivery that works no read.
 */
export const connectorWebhookFiled = z
  .object({
    scopeId: z.string().min(1).max(64),
    status: z.number().nullable(),
    type: z.string().min(1).max(64),
    code: z.string().min(1).max(64).nullable(),
    at: instant,
    cleared: z.literal(true).optional(),
  })
  .strict();
export type ConnectorWebhookFiled = z.infer<typeof connectorWebhookFiled>;
export const connectorWebhookSeen = z
  .object({
    ids: z.array(z.object({ id: z.string().min(1).max(200), until: instant }).strict()).max(CONNECTOR_WEBHOOK_SEEN_MAX),
    filed: z.array(connectorWebhookFiled).max(CONNECTOR_WEBHOOK_FILED_MAX).optional(),
  })
  .strict();
export type ConnectorWebhookSeen = z.infer<typeof connectorWebhookSeen>;

/** The request headers handed to the app, by scheme: what says which event it is, never the signature. */
export const CONNECTOR_WEBHOOK_FORWARDED_HEADERS: Readonly<Record<ConnectorWebhookScheme, readonly string[]>> = {
  github: ['content-type', 'x-github-event', 'x-github-delivery', 'x-github-hook-id', 'x-github-hook-installation-target-type', 'x-github-hook-installation-target-id'],
  'slack-v0': ['content-type', 'x-slack-request-timestamp', 'x-slack-retry-num', 'x-slack-retry-reason'],
};

/**
 * The route a provider is pointed at, one address per connection: `/connectors/webhooks/<connectionId>.<mark>`.
 * Only the control plane can make the mark, so an address is read from its answers, never put together.
 */
export const CONNECTOR_WEBHOOK_ROUTE = '/connectors/webhooks/:address';
export function connectorWebhookPath(connectionId: string, mark: string): string {
  return `/connectors/webhooks/${encodeURIComponent(connectionId)}.${encodeURIComponent(mark)}`;
}

/**
 * One verified delivery, as the `webhook` call carries it to the app: the id the platform remembered it
 * by, when it arrived, the forwarded headers and the raw body, which the app parses itself.
 */
export const connectorWebhookDelivery = z
  .object({
    id: z.string().min(1).max(200),
    scheme: connectorWebhookScheme,
    receivedAt: instant,
    headers: z.record(z.string().max(100), z.string().max(1024)),
    body: z
      .string()
      .refine((b) => new TextEncoder().encode(b).byteLength <= CONNECTOR_WEBHOOK_MAX_BODY_BYTES, {
        message: `a webhook body is at most ${CONNECTOR_WEBHOOK_MAX_BODY_BYTES} bytes`,
      }),
  })
  .strict();
export type ConnectorWebhookDelivery = z.infer<typeof connectorWebhookDelivery>;
