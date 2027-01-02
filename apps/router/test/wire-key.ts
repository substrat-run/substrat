import { generateKeyPairSync } from 'node:crypto';

/**
 * K-66: the router signs every call it makes, and refuses one it cannot sign, so a suite's router holds
 * a key as a deployed router must. Drawn per run, never written down.
 */
export const TEST_ROUTER_KEY = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url');
