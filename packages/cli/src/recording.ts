/**
 * `substrat recording scrub` (#3379): a recorded connector run, made fit to leave the dev server's
 * data directory. The recording `substrat dev --connectors record` writes holds the credential the
 * connector sent and the data the provider answered, so it is written under `.data/`, which a
 * scaffolded project ignores, and a replay from anywhere else refuses one that is not scrubbed.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { connectorRecording, scrubRecording } from '@substrat-run/contracts';

export interface ScrubFileOptions {
  /** Environment variables whose values are removed wherever they appear: the credential's fields. */
  secretEnv?: readonly string[];
  env?: NodeJS.ProcessEnv;
}

/** Scrub `input` into `output`; answers the line to print. */
export function scrubRecordingFile(input: string, output: string, options: ScrubFileOptions = {}): string {
  const env = options.env ?? process.env;
  const secrets = (options.secretEnv ?? []).map((name) => {
    const value = env[name];
    if (!value) throw new Error(`--secret-env ${name}: the variable is not set, so its value cannot be scrubbed`);
    return value;
  });
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(input, 'utf8'));
  } catch (e) {
    throw new Error(`cannot read the recording ${input}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const parsed = connectorRecording.safeParse(raw);
  if (!parsed.success) throw new Error(`${input} is not a connector recording: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  const scrubbed = scrubRecording(parsed.data, { secrets });
  writeFileSync(output, `${JSON.stringify(scrubbed, null, 2)}\n`);
  return (
    `scrubbed ${scrubbed.calls.length} call(s) into ${output}: credential headers, query parameters and fields, ` +
    `${secrets.length} named secret(s), e-mail addresses and binary bodies are removed. The scrub cannot know which ` +
    'other strings are a person\'s data — read the file before you commit it.'
  );
}
