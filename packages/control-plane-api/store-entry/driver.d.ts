/** The driver module the uploader substitutes for this specifier (#2289). Any class may be exported. */
declare module '__SUBSTRAT_STORE_DRIVER__' {
  const driver: Record<string, unknown>;
  export = driver;
}

/**
 * D-70: the module the uploader writes beside the supervised entry (`substrat-store-driver-code.js`),
 * substituted for this specifier. It holds the release's modules as bytes; see `supervisor.ts`.
 */
declare module '__SUBSTRAT_STORE_DRIVER_CODE__' {
  const code: unknown;
  export default code;
}
