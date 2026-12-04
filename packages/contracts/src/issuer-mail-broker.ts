/** Platform-supplied service binding and named entrypoint for an issuer's mail broker. */
export const ISSUER_MAIL_BROKER_BINDING = 'SUBSTRAT_ISSUER_MAIL_BROKER';
export const ISSUER_MAIL_BROKER_ENTRYPOINT = 'IssuerMailBrokerCalls';

/** On a pending read, 'start' or the last intent id owned by the drain when live began. */
export const ISSUER_MAIL_BROKER_AFTER_HEADER = 'x-substrat-issuer-mail-broker-after';
export const ISSUER_MAIL_BROKER_START = 'start';

export interface IssuerMailBrokerCallsBinding {
  kick(tenantId: string, scopeId: string): Promise<'driven' | 'not-live'>;
}
