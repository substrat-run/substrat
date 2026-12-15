import { z } from 'zod';
import { environmentName } from './environments.js';

/** Platform-supplied service binding and named entrypoint for an issuer's mail broker. */
export const ISSUER_MAIL_BROKER_BINDING = 'SUBSTRAT_ISSUER_MAIL_BROKER';
export const ISSUER_MAIL_BROKER_ENTRYPOINT = 'IssuerMailBrokerCalls';

/** On a pending read, 'start' or the last intent id owned by the drain when live began. */
export const ISSUER_MAIL_BROKER_AFTER_HEADER = 'x-substrat-issuer-mail-broker-after';
export const ISSUER_MAIL_BROKER_START = 'start';

export interface IssuerMailBrokerCallsBinding {
  kick(tenantId: string, scopeId: string): Promise<'driven' | 'not-live'>;
}

/** The issuer's read-only answer about its delivery mode (K-74, #3695). */
export const ISSUER_DELIVERY_MODE_PATH = '/internal/delivery-mode';

/**
 * What an issuer says about the delivery mode the platform last told it, read without telling it
 * anything (`GET /internal/delivery-mode`): the drain's pending read is what tells the mode, and a
 * readiness check must not move it. `issuerMailLive` is the issuer's acknowledgment that its mail
 * is owed to the live receiver: it holds a fence (`liveAfter`) and, as it reads its own bindings
 * now, both the platform's broker and the issuer-mail service are bound. `on` false means the issuer
 * holds no mode at all.
 */
export const issuerDeliveryModeState = z
  .object({
    on: z.boolean(),
    environment: environmentName.optional(),
    issuerMailLive: z.boolean(),
  })
  .strict();
export type IssuerDeliveryModeState = z.infer<typeof issuerDeliveryModeState>;
