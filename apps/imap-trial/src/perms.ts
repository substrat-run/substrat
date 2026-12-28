/**
 * What `substrat push` reads of this app: no module, no role, no permission key. The trial has no
 * person signed in to the platform, only the bridge's signed upgrade and an app password, so nothing
 * here is for a role to hold. The settings it is asked for are the five below.
 */
import { definePermissions, type EnvVarSpec } from '@substrat-run/contracts';

export const MODULES = [];
export const ROLES = [];

export const permissions = definePermissions({ modules: MODULES, roles: ROLES });

export const envSpec: Pick<EnvVarSpec, 'key' | 'label' | 'description' | 'required' | 'secret'>[] = [
  { key: 'IMAP_TRIAL', label: 'Switch', description: 'The word on, and the trial answers. Anything else, or nothing, and it does not.', required: false, secret: false },
  { key: 'IMAP_URL', label: 'Bridge URL', description: 'The whole URL the bridge is set to call, which is the one route the app answers.', required: false, secret: false },
  { key: 'IMAP_BRIDGE_KEYS', label: 'Bridge keys', description: 'A JSON list of { keyId, jwk }, the public half of each bridge machine key.', required: false, secret: false },
  { key: 'IMAP_ACCOUNT', label: 'Account name', description: 'The user name a mail client types.', required: false, secret: false },
  { key: 'IMAP_PASSWORD_SHA256', label: 'Password hash', description: 'The SHA-256 of the app password, in hex. Changing or clearing it ends every session signed in with the old one.', required: false, secret: true },
];
