// Web-standard everywhere this runs (Node, Workers); declared here so the connector pulls in
// no platform typings, exactly as the other connectors do with their `declare const`s. Only
// the members this package calls are declared.

interface CryptoKey {
  readonly type: string;
}
/** The JWK members this package reads: an RSA key's modulus and exponent. */
interface JsonWebKey {
  n?: string;
  e?: string;
}
interface CryptoKeyPair {
  publicKey: CryptoKey;
  privateKey: CryptoKey;
}

declare const crypto: {
  subtle: {
    generateKey(algorithm: object, extractable: boolean, usages: string[]): Promise<CryptoKeyPair | CryptoKey>;
    exportKey(format: 'jwk', key: CryptoKey): Promise<JsonWebKey>;
    exportKey(format: 'spki' | 'pkcs8', key: CryptoKey): Promise<ArrayBuffer>;
    importKey(format: 'pkcs8' | 'spki', data: Uint8Array, algorithm: object, extractable: boolean, usages: string[]): Promise<CryptoKey>;
    verify(algorithm: string | object, key: CryptoKey, signature: Uint8Array, data: Uint8Array): Promise<boolean>;
    sign(algorithm: string | object, key: CryptoKey, data: Uint8Array): Promise<ArrayBuffer>;
    digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
  };
  getRandomValues<T extends Uint8Array>(array: T): T;
  randomUUID(): string;
};

declare const console: { log(...data: unknown[]): void; warn(...data: unknown[]): void };
declare const TextEncoder: new () => { encode(input: string): Uint8Array };
declare const TextDecoder: new () => { decode(input: Uint8Array): string };
declare const AbortSignal: { timeout(ms: number): unknown };
declare function btoa(data: string): string;
declare function atob(data: string): string;

declare class URL {
  constructor(url: string, base?: string);
  readonly protocol: string;
  readonly host: string;
  readonly hostname: string;
  readonly pathname: string;
}

declare class URLSearchParams {
  constructor(init?: Record<string, string>);
  set(name: string, value: string): void;
  toString(): string;
}
