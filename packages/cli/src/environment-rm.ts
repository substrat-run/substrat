import type { AppEnvironmentView } from '@substrat-run/contracts';

/**
 * What `environment rm --delete-data` will delete, said before it asks: the environment's preview with
 * all its data (no copy is taken, and none can restore it), its settings, and the scripts that go with it.
 */
export function deleteDataLines(slug: string, env: AppEnvironmentView): string[] {
  const earlier = env.earlierMajors?.length ?? 0;
  return [
    `Deleting the environment '${env.name}' of ${slug} deletes, for good:`,
    `  - its preview${env.url ? ` (${env.url})` : ''} and every row of data in it; no copy is taken, and nothing can restore it`,
    `  - the name, and what it holds of its own (effects, recordings, peer pairs, settings); running jobs on the preview are cancelled`,
    ...(env.serving?.ref ? [`  - its own script (${env.serving.ref}), unless something else holds it`] : []),
    ...(earlier > 0 ? [`  - ${earlier} script${earlier === 1 ? '' : 's'} it left for a newer major, unless something else holds ${earlier === 1 ? 'it' : 'them'}`] : []),
    `Production is not touched.`,
  ];
}

/** What the guard needs from outside, so it can be driven without a terminal or a network. */
export interface DeleteDataIo {
  /** The app's environments; a read that fails throws. */
  list: () => Promise<AppEnvironmentView[]>;
  print: (line: string) => void;
  /** The line a person types, or `undefined` at the end of input. */
  ask: (question: string) => Promise<string | undefined>;
  isTerminal: boolean;
}

/**
 * The one door to a data-deleting `environment rm`: `{ go: true }` only when the environment is read,
 * its deletion is listed, and a person typed its name (or `--yes` was given). Anything else, an unknown
 * answer included, is a refusal that says nothing was deleted, and no delete may be sent.
 */
export async function confirmDeleteData(
  opts: { slug: string; name: string; yes: boolean },
  io: DeleteDataIo,
): Promise<{ go: true } | { go: false; message: string }> {
  let envs: AppEnvironmentView[];
  try {
    envs = await io.list();
  } catch {
    return { go: false, message: 'could not read the environments, so nothing was deleted' };
  }
  const env = envs.find((e) => !e.production && e.name === opts.name);
  if (!env) return { go: false, message: `'${opts.name}' is not an environment of ${opts.slug}: nothing was deleted` };
  for (const line of deleteDataLines(opts.slug, env)) io.print(line);
  if (opts.yes) return { go: true };
  if (!io.isTerminal) {
    return { go: false, message: `nothing was deleted: type its name at a terminal, or pass --yes to delete '${opts.name}' and its data without asking` };
  }
  // `ask` trims what is typed, so the name is compared as typed less its edges.
  if ((await io.ask(`Type '${opts.name}' to delete it and its data: `)) !== opts.name) return { go: false, message: 'nothing was deleted' };
  return { go: true };
}
