/**
 * #3466, Track B row 25: a held restore's dump travels once, in the control plane's signed body.
 * Depends on contracts alone, so the scope class (which is also the facet's) reads it back without the
 * wire verifier in its bundle.
 */
import { scopeDumpObject, scopeDumpRows, z } from '@substrat-run/contracts';

/** A dump's tables as the door hands them on: its schema keeps these fields of each, and no others, and reads tagged cells back. */
const doorTables = z.array(
  z.object({ name: z.string(), ddl: z.string(), columns: z.array(z.string()), rows: scopeDumpRows, objects: z.array(scopeDumpObject).optional(), objectKinds: z.array(z.string()).optional() }),
);

/**
 * The restore methods, whose dump travels once: in the signed body. The stub sends `null` in its place
 * (`withoutSignedTables`) whenever it carries a proof, and whichever class runs the call reads it back
 * from the body: a supervisor after verifying it, the object form or a supervisor with the switch off
 * without (`argsWithSignedTables`), which trusts the body as far as it trusted the arguments before.
 * A dump is carried under the 32 MiB a Durable Object RPC message holds, so two copies in one call
 * would refuse a restore one copy fits.
 */
export const SIGNED_DUMP_METHODS: ReadonlySet<string> = new Set(['importDumpChecked', 'importDumpJudged']);

/** The signed body's tables as the door hands them on, or undefined where they are not a dump's. */
export function signedTablesOf(body: unknown): z.infer<typeof doorTables> | undefined {
  if (body === null || typeof body !== 'object') return undefined;
  const tables = doorTables.safeParse((body as Record<string, unknown>).tables);
  return tables.success ? tables.data : undefined;
}

const proofBodyOf = (proof: unknown): string | undefined => {
  const body = (proof as { body?: unknown } | null | undefined)?.body;
  return typeof body === 'string' && body !== '' ? body : undefined;
};

/** The stub's side: a held restore's arguments without the dump, which the proof's body carries. */
export function withoutSignedTables(method: string, args: readonly unknown[], proof: unknown): unknown[] {
  return SIGNED_DUMP_METHODS.has(method) && proofBodyOf(proof) !== undefined ? [null, ...args.slice(1)] : [...args];
}

/** A held restore's arguments with the dump read back from the proof's body, unverified; others as given. */
export function argsWithSignedTables(method: string, args: readonly unknown[], proof: unknown): unknown[] {
  const body = proofBodyOf(proof);
  if (!SIGNED_DUMP_METHODS.has(method) || args[0] !== null || body === undefined) return [...args];
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [...args];
  }
  const tables = signedTablesOf(parsed);
  return tables ? [tables, ...args.slice(1)] : [...args];
}

