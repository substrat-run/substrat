/**
 * `--help` / `-h` anywhere on the command line (#4205).
 *
 * The dispatch used to honour them only as the FIRST word, so `substrat push --help` reached
 * `cmdPush`, which ignored the flag it did not know and pushed the current directory with the
 * stored credential, to whatever control plane the machine was logged in to. Help is now
 * decided before any command runs: no credential is read and nothing is sent.
 */

/** Command words that are another spelling of one USAGE names. */
const ALIASES: Readonly<Record<string, string>> = { env: 'environment' };

/**
 * Whether the line asks for help. A bare `--` ends the options, so a value after it that
 * happens to read `-h` is passed on rather than taken as a request for help.
 */
export function helpRequested(argv: readonly string[]): boolean {
  for (const token of argv) {
    if (token === '--') return false;
    if (token === '--help' || token === '-h') return true;
  }
  return false;
}

/**
 * The usage of one command, cut from the full text: each `  substrat <command> …` entry with
 * its continuation lines, then the options every command takes. A command USAGE does not name
 * (or none at all) gets the whole text.
 */
export function commandUsage(usage: string, command: string | undefined): string {
  if (!command || command.startsWith('-')) return usage;
  const name = ALIASES[command] ?? command;
  const lines = usage.split('\n');
  const entry = new RegExp(`^ {2}substrat ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: |$)`);
  const picked: string[] = [];
  let inEntry = false;
  for (const line of lines) {
    if (/^ {2}substrat /.test(line)) inEntry = entry.test(line);
    else if (line.trim() === '' || !line.startsWith(' ')) inEntry = false;
    if (inEntry) picked.push(line);
  }
  if (picked.length === 0) return usage;
  const options = lines.indexOf('Options (any command):');
  const optionLines: string[] = [];
  if (options >= 0) {
    for (const line of lines.slice(options)) {
      if (line.trim() === '' && optionLines.length > 0) break;
      optionLines.push(line);
    }
  }
  return ['Usage:', ...picked, '', ...optionLines, ''].join('\n');
}
