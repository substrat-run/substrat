import type { ScopeHost } from '@substrat-run/kernel';
import { ulid } from '@substrat-run/kernel';
import {
  connectionId,
  permissionKey,
  type Connection,
  type PlatformActorId,
  type ScopeId,
  type TenantId,
  type VerticalConnectorDeclaration,
} from '@substrat-run/contracts';

/**
 * The dashboard's provider-connection catalog (dashboard-ui.md §4.8) — which third-party
 * integrations the Integrations surfaces offer, and everything the UI + worker need to
 * offer them: the credential FORM (self-describing fields, the same move as the manifest
 * `envSpec`), and the GRANTS a connection of that provider needs to do its write-back.
 *
 * A vertical opts in by declaring the provider slug in its manifest `requires:` — the
 * field already rides push → registry → catalog (#427), and only `oidc-issuer` is
 * interpreted elsewhere. The per-app tab renders the declared subset; a declared-but-
 * unconnected provider is the "enabled, missing its settings" state, never a gate: a
 * connector dispatch with no live connection settles pending and retries, so connecting
 * later heals every queued delivery.
 */
export interface ProviderField {
  key: string;
  label: string;
  /** Write-only in the UI; never echoed back. All connection fields are stored sealed regardless. */
  secret: boolean;
  placeholder?: string;
  /**
   * #2100: the field may be left empty — an alternative, not part of the set. Microsoft 365's
   * client secret is one: left empty, the platform generates a certificate instead. Rare on
   * purpose; a provider credential is normally a set, every field of it required.
   */
  optional?: true;
  /**
   * A yes/no instruction rather than part of the credential: a checkbox, sent as `'yes'` when
   * ticked and left out otherwise, so it is always optional. Microsoft 365's "rotate the
   * certificate now" is one; the connector reads it and never stores it.
   */
  toggle?: true;
  /**
   * #3281: a choice between alternatives rather than part of the credential — Microsoft 365's
   * sign-in method. Sent as the chosen `value`; anything not listed is left out, never stored as
   * typed. The connector reads it and never stores it. A new connection starts on the first
   * choice; a rotation starts on the one the connection holds: the first whose `heldWhen` names a
   * key of the stored credential's summary (`ConnectionCredential.fields`).
   */
  choices?: { value: string; label: string; hint?: string; heldWhen?: string[] }[];
  /**
   * #3281: shown, and sent, only while the named choice field holds one of `values` (`''` for
   * the choice left out). A field hidden by its choice is dropped before the credential leaves
   * the dashboard, whatever the form held.
   */
  showWhen?: { field: string; values: string[] };
  /**
   * #3281: an `optional` field the dialog requires on a NEW connection while its `showWhen` choice
   * holds one of these values. Not when rotating: left empty there, the connector keeps what the
   * connection holds, and refuses in its own words when it holds nothing to keep.
   */
  requiredWhen?: string[];
  /** #3281: a date (`YYYY-MM-DD`) rather than text. */
  input?: 'date';
  /**
   * #3281: the value may come from a file, read in the browser: a text file (PEM) as its text, a
   * binary one (a DER `.cer`) as the base64 of its bytes — or be pasted. `accept` is the file
   * picker's filter.
   */
  file?: { accept: string };
}

export interface ProviderSpec {
  provider: string;
  name: string;
  description: string;
  monogram: string;
  /** The credential form. Every field is required — a provider credential is a set, not a sum of options. */
  fields: ProviderField[];
  /**
   * `'redirect'` when the primary connect is an OAuth-style consent round (#1220): the
   * UI leads with a Connect button (and a copyable connect link for when the provider
   * admin has no dashboard login) instead of the credential form. The form stays — it
   * is the operator fallback, and the shape a connected credential is rotated in.
   */
  connectFlow?: 'redirect';
  /**
   * #4315: the app connects this provider from inside itself, one connection per scope (its
   * connector declares `connect: 'app-scope'`). The tab lists those and offers no Connect.
   */
  connect?: 'app-scope';
  /** #4315: the connector takes uploads (it declares `upload`, signed with `presign.signing`), so a folder has a mode. */
  uploads?: true;
  /**
   * The permission keys granted to the connection on the connecting app's scope — the
   * whole authority a leaked provider token would carry, readable in the permission diff.
   */
  grants: string[];
  /**
   * The secret field that names WHICH provider account the credential reads, for a
   * provider where one app legitimately holds many (a bureau's Fortnox fleet — one
   * connection per client company). Passed to the plane as `externalAccountRef`, the
   * fourth leg of the upsert key: with it, a second account is a second connection;
   * without it, every consent lands on the same null-keyed row and "rotates" the
   * previous company's credential away. Leave unset for one-account providers, where
   * rotation-in-place is exactly what a re-paste should do.
   */
  accountRefField?: string;
  /**
   * #3211: which account a credential reads is not in the credential but in what the provider says
   * about it — a Stripe key holds no account id — so the control plane keys the connection on the
   * account its connect-time probe names (the registration's `accountFromProbe`, on every door a key
   * comes in by). A key for the same account rotates its connection; a key for another becomes a
   * second one. Said here too because it is what makes the door list a fleet and offer another
   * account; `pnpm lint:connector-grants` holds the two equal. Never with `accountRefField`.
   *
   * A provider whose probe cannot name the account leaves both unset, and every paste rotates its
   * one connection in place (Planima: a token is an account of several organizations).
   */
  accountFromProbe?: true;
  /**
   * #2098 — the connection sends mail as the tenant: the platform's email relay routes a
   * message whose `from` is one of its addresses through it. Said on the door because it is
   * part of what the tenant authorizes by connecting. Must agree with the connector's own
   * registration (`mail` in `apps/control-plane/src/connectors.ts`), which
   * `pnpm lint:connector-grants` checks in both directions.
   */
  sendsMail?: true;
  /**
   * #3221 — the connection takes payments: an app opens checkouts through it (the registration's
   * `checkout`). Each install then pays through ONE of the tenant's connections, so the app's door
   * says which, and lets the tenant choose another. `pnpm lint:connector-grants` holds this equal to
   * the registration.
   */
  takesPayments?: true;
  /**
   * #2100 — the connection may sign in with a certificate the PLATFORM generated, which the
   * tenant downloads from the connection and uploads on the provider's side, or (#3281) one the
   * owner generated and supplied. The detail view shows it; nothing about it is secret.
   */
  certificate?: true;
}

export const PROVIDERS: Record<string, ProviderSpec> = {
  scrive: {
    provider: 'scrive',
    name: 'Scrive',
    description: 'E-signing for documents and protocols.',
    monogram: 'Sc',
    // The OAuth1 four-part from Scrive's "API settings → personal access credentials",
    // keyed exactly as the connector's `scriveSecret` schema parses them.
    fields: [
      { key: 'clientId', label: 'Client credentials identifier', secret: false },
      { key: 'clientSecret', label: 'Client credentials secret', secret: true },
      { key: 'tokenId', label: 'Token credentials identifier', secret: false },
      { key: 'tokenSecret', label: 'Token credentials secret', secret: true },
    ],
    // `record-signature` lands the signature; `attach` lands the sealed signed PDF
    // (the attachmentTargets write gate). Without `attach` the reconcile retries the
    // upload forever — and since this list is the only place the dashboard door can
    // carry a grant, it must track what the connector's RETURN path needs.
    //
    // `protocol:read` is deliberately absent since #726. Reading the bound document is
    // a per-dispatch act, and its authority is now the delivery itself: the host admits
    // the attachments of the entity the delivered event names, resolved against the
    // deployment's own spine. There is no grant to hold, so there is none to miss —
    // which is the failure this catalog reproduced for months (#841, #711).
    grants: ['protocol:record-signature', 'protocol:attach'],
  },
  fortnox: {
    provider: 'fortnox',
    name: 'Fortnox',
    description: 'Swedish accounting — reads a company’s bookkeeping as SIE4.',
    monogram: 'Fx',
    // The service-consent round (#1220): the customer never sees the client pair —
    // it is a platform secret, and the consent yields the third value (tenantId).
    connectFlow: 'redirect',
    // The client-credentials triple, keyed exactly as the connector's `fortnoxSecret`
    // schema parses them. NOT the authorization-code flow's tokens: Fortnox mints an
    // access token on demand from these three, so there is no refresh token to store
    // and none to lose to a rotation race.
    //
    // `tenantId` is the company's numeric DatabaseNumber, and it is the field an
    // operator is most likely to get wrong — which is why the connect-time probe reads
    // `/companyinformation` and checks it comes back naming the same company.
    fields: [
      { key: 'clientId', label: 'Client ID', secret: false, placeholder: 'From the Fortnox Developer Portal' },
      { key: 'clientSecret', label: 'Client secret', secret: true },
      { key: 'tenantId', label: 'Tenant ID (DatabaseNumber)', secret: false, placeholder: '123456' },
    ],
    // Deliberately empty, and `FORTNOX_CONNECTION_GRANTS` says why at length: this
    // connector lands its ledger through the CONSUMING vertical's own operation, so the
    // permission it needs is that vertical's and is unknown here. `bindFortnoxScope`
    // verifies the grant at bind time instead, and refuses without it — so the hole this
    // list exists to prevent is closed by a mechanism rather than by a declaration.
    grants: [],
    // A bureau connects one client company per consent, all under one app: the
    // DatabaseNumber is what tells 200 connections apart on the upsert key.
    accountRefField: 'tenantId',
  },
  planima: {
    provider: 'planima',
    name: 'Planima',
    description: 'Planned facility maintenance — reads a maintenance plan and its costed actions.',
    monogram: 'Pl',
    // One static token, minted by a person in Planima under `account settings → API`,
    // and keyed exactly as the connector's `planimaSecret` schema parses it. There is
    // no consent round and no refresh: a Planima token does not expire, so `connectFlow`
    // stays the credential form.
    //
    // The placeholder says read-only for a reason that is not cosmetic. A Planima token
    // carries the full access of the user who minted it and there are no scopes to
    // narrow it with, so choosing WHICH user mints it is the only control available —
    // and this connector never writes.
    fields: [
      {
        key: 'token',
        label: 'API token',
        secret: true,
        placeholder: 'From account settings → API, minted as a read-only user',
      },
    ],
    // Deliberately empty, and `PLANIMA_CONNECTION_GRANTS` says why at length: this
    // connector lands its maintenance plan through the CONSUMING vertical's own
    // operation, so the permission it needs is that vertical's and is unknown here.
    // `bindPlanimaScope` verifies the grant at bind time instead, and refuses without
    // it — so the hole this list exists to prevent is closed by a mechanism rather than
    // by a declaration.
    grants: [],
    // No `accountRefField`, and that is a fact about Planima rather than an omission: a
    // token belongs to one customer ACCOUNT, which may hold several organizations, so no
    // single field names what the credential reads. One connection per app is therefore
    // correct, and a re-paste rotates it in place — which is what a re-paste should do
    // when there is only ever one. No `accountFromProbe` either (#3211), for the same reason:
    // its probe names the organizations a token reads, and no one account.
  },
  woocommerce: {
    provider: 'woocommerce',
    name: 'WooCommerce',
    description: 'An online store — reads its products and orders, and can set stock and complete orders.',
    monogram: 'WC',
    // Keyed as the connector's `woocommerceSecret` parses them. The key is made in WooCommerce →
    // Settings → Advanced → REST API by an administrator or shop manager (the probe reads the store's
    // own settings): Read permission for an app that only reads, Read/Write for one that sets stock
    // or completes orders (#3136).
    fields: [
      { key: 'storeUrl', label: 'Store URL', secret: false, placeholder: 'https://shop.example.com' },
      { key: 'consumerKey', label: 'Consumer key', secret: true, placeholder: 'ck_… — Read, or Read/Write to write back' },
      { key: 'consumerSecret', label: 'Consumer secret', secret: true, placeholder: 'cs_…' },
    ],
    // Empty for Planima's reason: the records land through the consuming vertical's own
    // operation, and `bindWooCommerceScope` verifies its permission at bind time.
    grants: [],
    // #3219: the probe names the store (its own `home_url`), so the plane keys the connection on it:
    // a key for the same store rotates it, a key for another store becomes a second connection.
    accountFromProbe: true,
  },
  shopify: {
    provider: 'shopify',
    name: 'Shopify',
    description: 'An online store — reads its products and orders.',
    monogram: 'Sh',
    // Keyed as the connector's `shopifySecret` parses them. The app is made in Shopify's Dev
    // Dashboard with the read_products and read_orders scopes (read_all_orders for orders older than
    // 60 days, read_customers to name the customer account), installed on the shop, and its client
    // ID and secret are on the app's Settings page. The connector never writes.
    fields: [
      { key: 'shop', label: 'Shop', secret: false, placeholder: 'acme.myshopify.com' },
      { key: 'clientId', label: 'Client ID', secret: false, placeholder: "From the app's Settings in the Dev Dashboard" },
      { key: 'clientSecret', label: 'Client secret', secret: true, placeholder: 'shpss_…' },
    ],
    // Empty for WooCommerce's reason: the records land through the consuming vertical's own
    // operation, and `bindShopifyScope` verifies its permission at bind time.
    grants: [],
    // The probe names the shop (its own myshopify.com name), so the plane keys the connection on it:
    // a credential for the same shop rotates it, one for another shop becomes a second connection.
    accountFromProbe: true,
  },
  ics: {
    provider: 'ics',
    name: 'Calendar (iCal address)',
    description: 'A Google, Outlook or iCloud calendar, read from its secret iCal address — read-only, refreshed as often as the calendar service updates its feed.',
    monogram: 'iC',
    // Keyed as the connector reads it: one field, the secret address in iCal format (Google Calendar:
    // Settings → Integrate calendar → Secret address in iCal format). The address IS the credential:
    // stored sealed, never shown again once saved, and sent only to its own host (#3562).
    fields: [{ key: 'url', label: 'Secret address in iCal format', secret: true, placeholder: 'https://calendar.google.com/calendar/ical/…/basic.ics' }],
    // Empty for WooCommerce's reason: events land through the consuming app's own operation, whose
    // permission is checked when a scope is bound.
    grants: [],
  },
  stripe: {
    provider: 'stripe',
    name: 'Stripe',
    description: 'Card and bank payments — your app opens a checkout, and paid orders land back in it.',
    monogram: 'St',
    // Keyed as the connector's `stripeSecret` parses it. A restricted key, made in Stripe →
    // Developers → API keys, with Checkout Sessions: Write, Events: Read and Webhook Endpoints:
    // Write (and optionally Account: Read, which lets Test connection show the account's name). A test
    // key (`rk_test_…`) connects test mode: checkouts complete with test cards and no money moves.
    fields: [{ key: 'secretKey', label: 'Restricted key', secret: true, placeholder: 'rk_live_… or rk_test_…' }],
    // Empty for WooCommerce's reason: outcomes land through the consuming app's own operation,
    // and the platform verifies its permission at bind time.
    grants: [],
    // #3211: the key holds no account id, and the probe names the account and mode, so the plane keys
    // the connection on that: a key for the same account and mode rotates it, a key for another (or a
    // test key beside a live one) becomes a second connection.
    accountFromProbe: true,
    // #3221: each app pays through one of those accounts, chosen on its Integrations tab.
    takesPayments: true,
  },
  bolagsverket: {
    provider: 'bolagsverket',
    name: 'Bolagsverket',
    description:
      "Stores your app's Bolagsverket API client (the Companies Registration Office) as a connection, " +
      'so your app can look organisation numbers up. Test connection checks that it can sign in and look organisations up.',
    monogram: 'Bv',
    // The OAuth2 client Bolagsverket issues after a kundanmälan, keyed exactly as the
    // connector's `bolagsverketCredential` schema parses it. The connection mints its own
    // short-lived tokens from the pair, so there is no consent round.
    fields: [
      { key: 'clientId', label: 'Client ID', secret: false, placeholder: 'From Bolagsverket, after the kundanmälan' },
      { key: 'clientSecret', label: 'Client secret', secret: true },
    ],
    // Empty, as `BOLAGSVERKET_CONNECTION_GRANTS` is: a lookup lands through the operation the app's
    // `connections` landing declares, and the platform grants that declaration's key.
    grants: [],
    // No `accountRefField`: one client per app, and a re-paste rotates it in place.
  },
  microsoft365: {
    provider: 'microsoft365',
    name: 'Microsoft 365',
    description:
      "Send mail as your organisation's own addresses, and keep documents in one Teams channel's folder, " +
      'through an app registration in your Entra directory. It signs in with a client secret (the quickest), ' +
      'a certificate generated for this connection (the most secure: its private key never leaves the platform), ' +
      'or a certificate of your own.',
    monogram: 'M3',
    fields: [
      { key: 'tenantId', label: 'Directory (tenant) ID', secret: false, placeholder: '00000000-0000-0000-0000-000000000000' },
      { key: 'clientId', label: 'Application (client) ID', secret: false, placeholder: '00000000-0000-0000-0000-000000000000' },
      { key: 'senders', label: 'Sender addresses (comma-separated)', secret: false, placeholder: 'noreply@example.com' },
      // Optional: only the channel-folder sync reads a site; a connection that only sends mail names none.
      // The site's own address — a sharing link (`/:f:/s/…`) is refused by the connector, naming the site it points into.
      {
        key: 'siteUrl',
        label: 'SharePoint site URL (for documents)',
        secret: false,
        optional: true,
        placeholder: 'https://example.sharepoint.com/sites/Team',
      },
      // `SIGN_IN_FIELD` in the connector (#3281), in the owner's order: the simplest first. `heldWhen`
      // names the summary keys `microsoft365CredentialSummary` writes for each method, so a rotation
      // starts on the method the connection holds. A switch to a generated certificate still under
      // way (`nextCertificate`) reads as the generated one, so a save continues it.
      {
        key: 'signInWith',
        label: 'Sign in with',
        secret: false,
        optional: true,
        choices: [
          {
            value: 'client-secret',
            label: 'Client secret',
            hint: 'The simplest. Microsoft generates it: Certificates & secrets → Client secrets → New. Paste its value, and the date Entra shows it expires.',
            heldWhen: ['clientSecret'],
          },
          {
            value: 'certificate',
            label: 'Platform-generated certificate',
            hint: 'The most secure: the private key never leaves the platform. After saving, download the certificate here and upload it under Certificates & secrets → Certificates. It is renewed before it ends.',
            heldWhen: ['nextCertificate', 'certificateGenerated'],
          },
          {
            value: 'own-certificate',
            label: 'Your own certificate',
            hint: 'A certificate you generated and your Entra admin already uploaded. Give its private key and its .cer. The platform does not renew it.',
            heldWhen: ['certificateSupplied'],
          },
        ],
      },
      // Shown with no choice too ('' — a caller from before the choice), where a given secret still signs in.
      {
        key: 'clientSecret',
        label: 'Client secret',
        secret: true,
        optional: true,
        showWhen: { field: 'signInWith', values: ['client-secret', ''] },
        requiredWhen: ['client-secret'],
      },
      // `CLIENT_SECRET_EXPIRY_FIELD` in the connector: the secret carries no end, Entra shows it.
      {
        key: 'clientSecretExpiresOn',
        label: 'Secret expires on',
        secret: false,
        optional: true,
        input: 'date',
        showWhen: { field: 'signInWith', values: ['client-secret', ''] },
      },
      // `OWN_KEY_FIELD` / `OWN_CERTIFICATE_FIELD` in the connector. Read once there, sealed, never echoed.
      {
        key: 'ownPrivateKey',
        label: 'Private key (PEM, unencrypted)',
        secret: true,
        optional: true,
        placeholder: '-----BEGIN PRIVATE KEY-----',
        showWhen: { field: 'signInWith', values: ['own-certificate'] },
        requiredWhen: ['own-certificate'],
        file: { accept: '.pem,.key,.txt' },
      },
      {
        key: 'ownCertificate',
        label: 'Certificate (.cer, DER or PEM)',
        secret: false,
        optional: true,
        placeholder: '-----BEGIN CERTIFICATE-----',
        showWhen: { field: 'signInWith', values: ['own-certificate'] },
        requiredWhen: ['own-certificate'],
        file: { accept: '.cer,.crt,.pem,.der' },
      },
      // `ROTATE_FIELD` in the connector. Without it, a save within 30 days of the certificate's end rotates anyway.
      // Never a certificate you supplied: the platform does not rotate that one.
      {
        key: 'rotateCertificate',
        label: 'Generate a new certificate now',
        secret: false,
        optional: true,
        toggle: true,
        showWhen: { field: 'signInWith', values: ['certificate', ''] },
      },
    ],
    // Mail lands nothing in a scope, and the channel-folder sync lands through the vertical's own
    // operation, checked at bind — so no standing grant (`MICROSOFT365_CONNECTION_GRANTS`).
    grants: [],
    sendsMail: true,
    certificate: true,
  },
};

/**
 * The door a vertical-defined connector gets (vertical-connectors.md §7.2): its declaration, read
 * off the vertical's registry record, as the same `ProviderSpec` a first-party provider has. No
 * consent round, mail sending, certificate or account key — those are first-party only (§9).
 */
export function verticalConnectorSpec(d: VerticalConnectorDeclaration): ProviderSpec {
  return {
    provider: d.provider,
    name: d.label,
    description: d.description,
    monogram: d.monogram ?? d.label.slice(0, 2).toUpperCase(),
    fields: d.fields.map((f) => ({
      key: f.key,
      label: f.label,
      secret: f.secret,
      ...(f.placeholder !== undefined ? { placeholder: f.placeholder } : {}),
      ...(f.optional ? { optional: true as const } : {}),
    })),
    grants: [...d.grants],
    ...(d.connect === 'app-scope' ? { connect: 'app-scope' as const } : {}),
    ...(d.upload && d.presign?.signing ? { uploads: true as const } : {}),
  };
}

/**
 * Every provider one vertical's apps offer: the first-party `PROVIDERS` its `requires` names, then
 * each connector it declares. Declaring a connector is requiring it, so it needs no `requires`
 * entry — and since only the declaring vertical's record carries it, a provider another vertical
 * declares is not in this list.
 */
export function providerSpecsFor(record: {
  requires?: readonly string[];
  connectors?: readonly VerticalConnectorDeclaration[];
}): ProviderSpec[] {
  const firstParty = (record.requires ?? []).filter((r) => Object.hasOwn(PROVIDERS, r)).map((r) => PROVIDERS[r]!);
  return [...firstParty, ...(record.connectors ?? []).map(verticalConnectorSpec)];
}

/**
 * The row a live vertical-defined connection keeps after the vertical's latest push stopped
 * declaring it. The running version may still be using the credential, so the tenant must still
 * be able to see and withdraw it — but there is no declaration left to connect or verify against,
 * hence no form.
 */
export function undeclaredConnectorSpec(provider: string): ProviderSpec {
  return {
    provider,
    name: provider,
    description: 'No longer declared by this app’s vertical. Disconnect it here to withdraw the credential.',
    monogram: provider.slice(0, 2).toUpperCase(),
    fields: [],
    grants: [],
  };
}

/** Parse + validate a credential body against the provider's declared fields. */
export function parseProviderSecret(spec: ProviderSpec, raw: unknown): Record<string, string> {
  const body = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const secret: Record<string, string> = {};
  const missing: string[] = [];
  // A field its choice hides is dropped, whatever the form held (#3281).
  const chosen = (field: string) => {
    const v = body[field];
    const choice = spec.fields.find((f) => f.key === field);
    return typeof v === 'string' && choice?.choices?.some((c) => c.value === v) ? v : '';
  };
  for (const f of spec.fields) {
    if (f.showWhen && !f.showWhen.values.includes(chosen(f.showWhen.field))) continue;
    const v = body[f.key];
    // A choice is one of its listed values or absent; anything else is left out, never stored as typed.
    if (f.choices) {
      const c = chosen(f.key);
      if (c) secret[f.key] = c;
      continue;
    }
    // A toggle is `'yes'` or absent; anything else is left out, never stored as typed.
    if (f.toggle) {
      if (v === 'yes') secret[f.key] = 'yes';
      continue;
    }
    // `requiredWhen` is the dialog's, for a new connection: here an empty one may be a rotation
    // keeping what is stored, which only the connector can judge.
    if (typeof v === 'string' && v.trim() !== '') secret[f.key] = v.trim();
    else if (!f.optional) missing.push(f.key);
  }
  if (missing.length > 0) {
    throw new Error(`missing credential field${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`);
  }
  return secret;
}

/**
 * Whether a connection serves one app (#3201): the tenant's connection serves every app of its
 * vertical, and a scope's own connection only the app it is the own connection of. So an app's
 * Integrations tab lists, inspects and disconnects its own and the tenant's, never a sibling's.
 */
export function servesApp(row: Pick<Connection, 'ownerScopeId'>, appScopeId: string): boolean {
  return (row.ownerScopeId ?? null) === null || row.ownerScopeId === appScopeId;
}

/** The live (non-revoked) row for one provider, if any — expired/error rows are still THE row; rotation revives them. */
/** Every live row for a provider, newest first (ids are ulids, so id order is creation order). */
export function liveConnectionsFor(rows: Connection[], provider: string): Connection[] {
  return rows
    .filter((r) => r.provider === provider && r.status !== 'revoked')
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/**
 * THE connection for the single-connection screens. The null-ref row wins (the
 * one-account shape every provider had before `accountRefField`); an account-keyed
 * fleet falls back to its newest row, so "connected" is answered truthfully — but a
 * caller about to ACT on the row (revoke) must use `liveConnectionsFor` and refuse to
 * pick among many, because "the newest client company" is nobody's intent.
 */
export function liveConnectionFor(rows: Connection[], provider: string): Connection | undefined {
  const live = liveConnectionsFor(rows, provider);
  return live.find((r) => r.externalAccountRef === null) ?? live[0];
}

/**
 * The EMBEDDED-mode upsert — the same semantics as the control plane's
 * `/tenants/:t/connections` (create, or rotate the one live row in place so its grant
 * tuples survive; grants re-applied idempotently), effected directly on this
 * deployment's own directory because there is no shared plane to relay to. In embedded
 * mode this directory is also the one the local connector runtime opens, so the row
 * lands where it is consumed — the same invariant the connected mode gets by relaying.
 */
export async function upsertLocalConnection(
  host: ScopeHost,
  actor: PlatformActorId,
  input: {
    tenantId: TenantId;
    scopeId: ScopeId;
    vertical: string;
    spec: ProviderSpec;
    secret: Record<string, string>;
    label?: string;
    createdBy: string;
  },
): Promise<{ connectionId: string; created: boolean }> {
  const rows = await host.admin.listConnections(actor, {
    tenantId: input.tenantId,
    vertical: input.vertical,
    provider: input.spec.provider,
  });
  // The same account leg the plane's upsert keys on: a spec with `accountRefField`
  // rotates per account, everything else keeps the one null-ref row.
  const ref = (input.spec.accountRefField && input.secret[input.spec.accountRefField]) || null;
  // The door makes the tenant's connection, so a scope's own (#2732, #3201) is never what it rotates.
  const live = rows.filter((r) => r.externalAccountRef === ref && (r.ownerScopeId ?? null) === null);
  let id;
  let created;
  if (live.length === 0) {
    id = connectionId.parse(ulid());
    await host.admin.createConnection(actor, {
      // No expiresAt: none of scrive, fortnox or planima has a refresh credential with a horizon (connections.md §3.6), so null ("not reported") is true.
      id,
      tenantId: input.tenantId,
      vertical: input.vertical,
      provider: input.spec.provider,
      label: input.label ?? input.spec.name,
      ...(ref ? { externalAccountRef: ref } : {}),
      secret: input.secret,
      createdBy: input.createdBy,
    });
    created = true;
  } else {
    id = live[0]!.id;
    await host.admin.updateConnectionSecret(actor, id, input.secret, undefined, { rotatedBy: input.createdBy, tenantId: input.tenantId });
    created = false;
  }
  for (const permission of input.spec.grants) {
    await host.admin.grantToConnection(actor, {
      connectionId: id,
      permission: permissionKey.parse(permission),
      node: { tenantId: input.tenantId, scopeId: input.scopeId },
      grantedBy: actor,
    });
  }
  return { connectionId: id, created };
}
