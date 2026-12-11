/**
 * The command line of the lake scripts, held to a closed list.
 *
 * These scripts act on the production lake, and each one used to look for the flags it knew and
 * ignore the rest. `lake-provision --help` was therefore a real provisioning run, and a mistyped
 * `--dry-run` of the refill would have reopened the fleet's outboxes. So a word that is not on the
 * list is refused, before anything is read or called.
 *
 * `flags` take no value, `values` take one (`--name x` or `--name=x`). Returns the flags that were
 * given and the values by name, or `{ error }`.
 */
export function parseLakeArgs(argv, { flags, values }) {
  const on = new Set();
  const value = {};
  for (let i = 0; i < argv.length; i += 1) {
    const word = argv[i];
    if (word === '--') continue; // what pnpm may pass on between its own words and the script's
    if (word === '-h') {
      on.add('help');
      continue;
    }
    const [, name, given] = /^--([a-z][a-z-]*)(?:=(.*))?$/s.exec(word) ?? [];
    if (name !== undefined && flags.includes(name)) {
      if (given !== undefined) return { error: `--${name} takes no value` };
      on.add(name);
    } else if (name !== undefined && values.includes(name)) {
      const v = given ?? argv[++i];
      if (v === undefined || v === '' || v.startsWith('--')) return { error: `--${name} needs a value` };
      if (name in value) return { error: `--${name} is given twice` };
      value[name] = v;
    } else return { error: `${word} is not something this script takes` };
  }
  return { on, value };
}

/** Print the help and exit 0, or the error and the help and exit 2. Otherwise, the parsed line. */
export function lakeArgsOrExit(argv, spec, help) {
  const parsed = parseLakeArgs(argv, spec);
  if (parsed.error) {
    console.error(`✗ ${parsed.error}. Nothing was read or changed.\n\n${help}`);
    process.exit(2);
  }
  if (parsed.on.has('help')) {
    console.log(help);
    process.exit(0);
  }
  return parsed;
}
