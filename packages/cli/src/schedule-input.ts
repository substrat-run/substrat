/**
 * A schedule hands its operation the `input` its declaration carries, and nothing when it carries
 * none. The host parses that like any other invocation's input, so a schedule whose operation does
 * not accept it is refused on every run, with nothing to see before the first one.
 *
 * Asked at push and at `push --check`, never by a host: a version already served keeps starting.
 */

interface ScheduledModule {
  manifest: { id: string; schedules?: readonly { operation: string; input?: unknown; purge?: unknown }[] | undefined };
  /** The kernel's `BoundOperations`, read structurally: this package does not depend on the kernel. */
  operations?: { inputs?: Readonly<Record<string, { parse(value: unknown): unknown }>> };
}

/** One line per schedule whose operation refuses what the schedule hands it. */
export function scheduleInputOffences(modules: readonly ScheduledModule[]): string[] {
  const offences: string[] = [];
  for (const { manifest, operations } of modules) {
    for (const schedule of manifest.schedules ?? []) {
      // A purge schedule's operation is handed the id of each due row by the scope, not this input.
      if (schedule.purge) continue;
      const schema = operations?.inputs?.[schedule.operation];
      if (!schema) continue;
      const why = refusal(schema, schedule.input);
      if (why === null) continue;
      const none = schedule.input === undefined;
      const remedy = none && refusal(schema, {}) === null ? 'add `input: {}` to it' : 'give it an `input` the operation accepts';
      offences.push(
        `${manifest.id}'s schedule of '${schedule.operation}' hands it ${none ? 'no input' : 'an input'} the operation ` +
          `refuses (${why}), so every run would fail; ${remedy}`,
      );
    }
  }
  return offences;
}

/** Why `schema` refuses `value`, or `null` when it accepts it. */
function refusal(schema: { parse(value: unknown): unknown }, value: unknown): string | null {
  try {
    schema.parse(value);
    return null;
  } catch (e) {
    const issues = (e as { issues?: unknown }).issues;
    if (!Array.isArray(issues)) return e instanceof Error ? e.message : String(e);
    return (issues as { path?: PropertyKey[]; message: string }[])
      .map((i) => (i.path?.length ? `${i.path.map(String).join('.')}: ${i.message}` : i.message))
      .join('; ');
  }
}
