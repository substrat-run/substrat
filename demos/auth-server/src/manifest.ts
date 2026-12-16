import type { EnvVarSpec } from '@substrat-run/contracts';

/**
 * The auth-server's declared environment — self-describing config so a host or console can
 * render a settings form (placeholder + description) and validate the required keys before
 * deploy. This is the standalone-app manifest: the auth server is its own worker script, so
 * its own secrets are per-deployment (unlike a hosted dispatch vertical, whose one script
 * serves many tenants and so takes per-tenant config through the connection store).
 *
 * The runtime source for the auth server's config surface — the same keys the DO reads off
 * `this.env` (src/auth-do.ts) and the Node dev server reads from process.env. The single
 * declaration (#1206): `src/permissions.ts` re-exports this as `envSpec`, which is what
 * `substrat push` uploads — package.json carries no copy, and `test/envspec.test.ts`
 * guards the wiring.
 */
export const AUTH_SERVER_ENV: EnvVarSpec[] = [
  { key: 'TWILIO_ACCOUNT_SID', label: 'Twilio account SID', description: 'Twilio account used for SMS verification. Configure all three Twilio keys to enable SMS.', placeholder: 'AC…', required: false, secret: false, group: 'SMS verification' },
  { key: 'TWILIO_AUTH_TOKEN', label: 'Twilio auth token', description: 'Credential for the Twilio Verify API. Delivered as a secret.', required: false, secret: true, group: 'SMS verification' },
  { key: 'TWILIO_VERIFY_SERVICE_SID', label: 'Twilio Verify service SID', description: 'Verify service that sends and checks SMS codes. Enable Fraud Guard and destination restrictions in Twilio.', placeholder: 'VA…', required: false, secret: false, group: 'SMS verification' },
  {
    key: 'PUBLIC_ORIGIN',
    label: 'Issuer origin',
    description: 'Optional pin for the OIDC `issuer`. Leave blank on the platform: the issuer derives itself from the hostname each request arrives on (the install’s platform hostname or a bound custom domain), so discovery is always self-consistent. Set only when the request origin cannot be trusted (e.g. standalone behind a rewriting proxy).',
    placeholder: 'blank ⇒ the hostname the request arrived on',
    required: false,
    secret: false,
    group: 'Issuer',
  },
  {
    key: 'ADMIN_EMAIL',
    label: 'Admin email',
    description: 'Bootstrap administrator address. With ADMIN_PASSWORD, the first admin is seeded on init — no setup-screen race. Leave both blank to bootstrap via the setup screen instead.',
    placeholder: 'admin@example.com',
    required: false,
    secret: false,
    group: 'Bootstrap',
  },
  {
    key: 'ADMIN_PASSWORD',
    label: 'Admin password',
    description: 'Bootstrap administrator password (at least 8 characters). Delivered as a secret; change it after first sign-in.',
    placeholder: 'at least 8 characters',
    required: false,
    secret: true,
    group: 'Bootstrap',
  },
  {
    key: 'ALLOW_SIGNUP',
    label: 'Allow sign-up',
    description: 'Let visitors create their own account (`true`/`false`). Off by default: an issuer that accepts strangers is a decision, not a default. Administrators can always create accounts from the dashboard, and this key is also togglable there — the dashboard writes this same value.',
    placeholder: 'false',
    required: false,
    secret: false,
    group: 'Accounts',
  },
  {
    key: 'REQUIRE_EMAIL_VERIFICATION',
    label: 'Require email verification (deprecated)',
    description:
      'Deprecated: set this on the Username-Password connection instead (Connections → Username-Password → Settings), where it now lives. Read only as the fallback for an issuer whose connection has no value of its own yet; once the connection has one, this key is ignored. `true`/`false`, off by default. On, a password sign-in is refused until the account’s email address is verified, a new account is signed in by the link in its verification mail, and an unverified person who tries to sign in is sent a fresh link.',
    placeholder: 'false',
    required: false,
    secret: false,
    group: 'Accounts',
  },
  {
    key: 'ACCOUNT_LINKING',
    label: 'Account linking',
    description:
      'What happens when a federated sign-in\u2019s email address already belongs to an account here: `link` (join them \u2014 the upstream must vouch for the address or be trusted, and the local account must have a verified one) or `block` (never join implicitly; the person signs in the way they already can and connects the provider from inside that session). Defaults to `link`, which is what this issuer did before the key existed. Togglable from the dashboard, which writes this same value. Keeping two separate accounts at one address is deliberately not an option \u2014 Better Auth resolves an email to exactly one user.',
    placeholder: 'link',
    required: false,
    secret: false,
    group: 'Accounts',
  },
  {
    key: 'MACHINE_SCOPES',
    label: 'Machine client scopes',
    description:
      'The scopes a machine-to-machine client (`client_credentials`) may be granted, separated by spaces or commas. The ceiling for every such client: one is registered with a subset, and a scope removed here stops being minted on the next token request. Blank ⇒ no machine client can be registered or get a token. The sign-in scopes (openid, profile, email, offline_access) are refused — a machine token has no person behind it. These scopes are advertised in discovery, and are never granted through a person’s sign-in. Also editable from the dashboard (APIs \u2192 Machine access), which writes this same value.',
    placeholder: 'reports:read billing:write',
    required: false,
    secret: false,
    group: 'Applications',
  },
  {
    key: 'SUPABASE_LEGACY_JWT_SECRET',
    label: 'Supabase legacy JWT secret',
    description:
      'Accept access tokens a Supabase project already issued, for a project still on the LEGACY shared secret (Settings \u2192 API \u2192 JWT Secret). Only for that case: a project with asymmetric signing keys should be added as an ordinary upstream in Sign-in providers instead \u2014 a redirect, with no shared secret held here. Set this and SUPABASE_ISSUER together, or the endpoint is not mounted at all. Anyone holding this secret can mint a token for any user of that project, which is why Supabase is retiring it.',
    placeholder: 'the project\u2019s JWT secret',
    required: false,
    secret: true,
    group: 'Supabase',
  },
  {
    key: 'SUPABASE_ISSUER',
    label: 'Supabase project auth URL',
    description:
      'The issuer the accepted tokens must declare \u2014 the project URL with `/auth/v1` on the end. A bare project URL is accepted and the suffix added. Required alongside SUPABASE_LEGACY_JWT_SECRET: without it a valid signature says nothing about which project a token came from.',
    placeholder: 'https://abcdefghijklmnopqrst.supabase.co/auth/v1',
    required: false,
    secret: false,
    group: 'Supabase',
  },
  {
    key: 'SUPABASE_ALLOW_SIGNUP',
    label: 'Supabase may create accounts',
    description:
      'Whether a Supabase user with no account here gets one (`true`/`false`). Unlike ALLOW_SIGNUP this defaults to TRUE: configuring the secret is already the decision, and the bridge admits exactly the people that one project authenticated. What happens when the address already belongs to an account here is ACCOUNT_LINKING\u2019s answer, not this key\u2019s.',
    placeholder: 'true',
    required: false,
    secret: false,
    group: 'Supabase',
  },
  {
    key: 'ISSUER_THEME',
    label: 'Login theme',
    description: 'How every hosted sign-in screen looks unless an application overrides it: one JSON theme file (see THEMING.md in the auth-server). Also editable from the dashboard (Branding), which writes this same value. A value that does not parse is ignored and the built-in look is used.',
    placeholder: '{"colorPrimary":"#0a6847"}',
    required: false,
    secret: false,
    group: 'Branding',
  },
  {
    key: 'ISSUER_LOCALE',
    label: 'Default language',
    description: 'The language of the hosted screens when a browser offers none we speak, and of mail with no browser behind it, such as an invitation: `sv` or `en`. Also editable from the dashboard (Branding), which writes this same value. Absent means English.',
    placeholder: 'en',
    required: false,
    secret: false,
    group: 'Branding',
  },
  {
    key: 'EMAIL_FROM_NAME',
    label: 'Sender name',
    description: 'The name mail from this issuer is sent under. Absent means Substrat Auth.',
    placeholder: 'Acme',
    required: false,
    secret: false,
    group: 'Email',
  },
  {
    key: 'EMAIL_FROM',
    label: 'Sender address',
    description: 'The From address for password-reset and verification mail. Its domain must be onboarded for sending. Absent ⇒ a safe default; without an EMAIL binding, mail is dropped.',
    placeholder: 'no-reply@send.example.com',
    required: false,
    secret: false,
    group: 'Email',
  },
  // K-71's first half (`src/expiry-prune.ts`). Off until an operator turns it on: deleting is
  // the one step a revert cannot undo, so `count` comes first and reports what `on` would do.
  {
    key: 'PRUNE_EXPIRED',
    label: 'Delete expired sessions and tokens',
    description:
      'Delete sessions, OAuth access and refresh tokens, sign-in challenges and client-assertion markers once they are past their expiry plus the grace below. `off` (the default) deletes nothing; `count` logs what would be deleted and deletes nothing; `on` deletes, in small batches from the issuer\'s own timer. A session is kept while any token still names it.',
    placeholder: 'off',
    required: false,
    secret: false,
    group: 'Maintenance',
  },
  {
    key: 'PRUNE_GRACE_HOURS',
    label: 'Keep expired rows for (hours)',
    description: 'How long an expired session, token or challenge is kept past its own expiry before it may be deleted. Default 24.',
    placeholder: '24',
    required: false,
    secret: false,
    group: 'Maintenance',
  },
  // #3360 (one-model §5.6): the person exchange. Off until an operator turns it on, because it is
  // the one exchange that takes a bearer an MCP CLIENT holds, not one issued to the app itself.
  {
    key: 'MCP_PERSON_EXCHANGE',
    label: 'Let an app call another app\'s MCP endpoint as the person',
    description:
      'When `on`, an app of this team that a person reached through its own MCP endpoint may trade that person\'s token for a five-minute token for another app\'s MCP endpoint, as the same person, where that app delegates to it on both the `mcp` and the `peer` channel. A stolen token for the first app\'s endpoint then reaches every app that delegates to it, for as long as the stolen token lives. `off` (the default) refuses every such exchange.',
    placeholder: 'off',
    required: false,
    secret: false,
    group: 'Delegation',
  },
];

/**
 * The capabilities this vertical PROVIDES (manifest `provides`, marketplace-publish.md §4):
 * it serves OIDC discovery/JWKS/token and registers relying parties programmatically
 * (RFC 7591), so an installing app that `requires: ['oidc-issuer']` can be bound to an
 * instance of it — issuer resolved from the instance's hostname, client minted by dynamic
 * registration — instead of hand-copied OIDC_* env (#427). MIRRORED in `package.json`
 * `substrat.offers` as `@substrat/oidc-issuer@1`, which `substrat push` folds into `provides`
 * (D-89); the drift test guards the pair.
 */
export const AUTH_SERVER_PROVIDES = ['oidc-issuer'];

/** The standalone app manifest — slug + name + declared environment + capabilities. */
export const authServerManifest = {
  slug: 'auth-server',
  name: 'Auth Server',
  envSpec: AUTH_SERVER_ENV,
  provides: AUTH_SERVER_PROVIDES,
};
