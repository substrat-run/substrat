// Web-standard everywhere this runs (Node, Workers); declared here so the package pulls in no
// platform typings. Only the members this package calls are declared.

declare const TextDecoder: new () => { decode(input?: Uint8Array): string };
declare const TextEncoder: new () => { encode(input: string): Uint8Array };
declare function atob(data: string): string;
declare function btoa(data: string): string;
declare const crypto: { subtle: { digest(algorithm: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer> }; getRandomValues<T extends Uint8Array>(array: T): T };
declare function setTimeout(callback: () => void, ms: number): unknown;
declare function clearTimeout(timer: unknown): void;
