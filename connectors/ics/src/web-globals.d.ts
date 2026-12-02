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
