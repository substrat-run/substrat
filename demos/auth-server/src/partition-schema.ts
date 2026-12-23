import { PARTITION_CLAIM_STATEMENTS, SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import { MAY_BELONG_TO_NOBODY, PERSON_MODELS } from './partition-route.js';

/**
 * The DDL of each object of a partitioned shared issuer (K-71), cut from the one issuer's
 * generated statements (`db/ddl.generated.ts`) by the table each creates or indexes.
 *
 * - A **partition** holds a person's tables (the person models of `src/partition-route.ts`) and
 *   the claims (`PARTITION_CLAIM_STATEMENTS`).
 * - The **configuration object** holds everything else: clients, resources, keys, client
 *   assertions and the issuer's own tables. It also keeps the OAuth token tables, for a token
 *   that belongs to no person (a `client_credentials` grant's), which the router sends there.
 *
 * A foreign key into the other object is left out, since no SQLite can hold one across two
 * objects: a consent or token names its client, which is configuration, and a client may name
 * the person who registered it. What such a key did, the partitioned adapter does instead, or
 * the issuer's own code does across objects: removing a client deletes its tokens and consents
 * in every partition. Keys between a person's own rows (a session's user, a token's session)
 * stay, since they are always in one partition.
 *
 * A live issuer's own object is created from `SCHEMA_STATEMENTS` before its switch is on, so the
 * switch takes a client's key to its registrant out (`releaseClientRegistrant`, `db/upgrade.ts`).
 * That is the one such key a row there can use: the token tables keep theirs, always NULL, since a
 * token that names a person is in their partition.
 */

/** A model's table, as the emitter names it (`scripts/gen-schema.mts`): snake case. */
export function tableOf(model: string): string {
  return model.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

/**
 * The issuer's own tables of a person's rows (K-71: memberships and activity), kept beside them.
 * The issuer's code reaches them through `People` (`src/people.ts`, `src/person-ops.ts`).
 * `place_member` is a login's places (#1670): the apps that reported this person bound. `scim_user`
 * is what a SCIM master provisioned them as (`scim-store.ts`).
 */
export const ISSUER_PERSON_TABLES: readonly string[] = ['user_activity', 'user_client_activity', 'place_member', 'scim_user'];

/** The tables a partition keeps. */
export const PERSON_TABLES: ReadonlySet<string> = new Set([...[...PERSON_MODELS].map(tableOf), ...ISSUER_PERSON_TABLES]);

const TABLE = /^CREATE TABLE IF NOT EXISTS (\w+) \(/;
const INDEX = /^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS \w+ ON (\w+) \(/;
const REFERENCE = / REFERENCES (\w+)\(\w+\)(?: ON DELETE (?:CASCADE|SET NULL|SET DEFAULT|RESTRICT|NO ACTION))?/g;

function tableOfStatement(statement: string): string {
  const name = TABLE.exec(statement)?.[1] ?? INDEX.exec(statement)?.[1];
  if (name === undefined) throw new Error(`partition-schema: no table in '${statement.slice(0, 60)}…'`);
  return name;
}

/** `statement` without its foreign keys into tables kept in the other object. */
function withoutReferences(statement: string, elsewhere: (table: string) => boolean): string {
  return statement.replace(REFERENCE, (clause, table: string) => (elsewhere(table) ? '' : clause));
}

/** What a partition is created from. */
export const PARTITION_STATEMENTS: readonly string[] = [
  ...SCHEMA_STATEMENTS.filter((s) => PERSON_TABLES.has(tableOfStatement(s))).map((s) =>
    withoutReferences(s, (table) => !PERSON_TABLES.has(table)),
  ),
  ...PARTITION_CLAIM_STATEMENTS,
];

/** The person tables the configuration object keeps as well, for rows that belong to nobody. */
const NOBODY_TABLES: ReadonlySet<string> = new Set([...MAY_BELONG_TO_NOBODY].map(tableOf));

const inConfig = (table: string): boolean => !PERSON_TABLES.has(table) || NOBODY_TABLES.has(table);

/** What the configuration object is created from. */
export const CONFIG_STATEMENTS: readonly string[] = SCHEMA_STATEMENTS.filter((s) => inConfig(tableOfStatement(s))).map((s) =>
  withoutReferences(s, (table) => !inConfig(table)),
);
