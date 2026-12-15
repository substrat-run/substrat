/** A Text module: wrangler's default rule loads `*.txt` as its contents (`vitest.broker-facet.config.ts`). */
declare module '*.txt' {
  const text: string;
  export default text;
}
