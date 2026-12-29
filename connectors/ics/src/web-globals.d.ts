// Web-standard everywhere this runs (Node, Workers); declared here so the connector pulls in no
// platform typings, as the other connectors do. Only the members this package calls are declared.

declare const crypto: {
  subtle: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> };
};

declare const TextEncoder: new () => { encode(input: string): Uint8Array };

declare const URL: new (input: string) => {
  protocol: string;
  username: string;
  password: string;
  hostname: string;
  port: string;
  pathname: string;
  search: string;
  hash: string;
  href: string;
};

// The script's door (`script.ts`) is a fetch handler.
declare const console: { warn(message: string): void };

declare class Request {
  readonly method: string;
  readonly url: string;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
}

declare class Response {
  constructor(body?: string | null, init?: { status?: number; headers?: Record<string, string> });
}
