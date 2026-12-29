/**
 * The approvals mod's reading of the world (#3146): which Bash calls run the `substrat` CLI,
 * which of those pass a person's approval, and what a design gate or a refused promote
 * printed. Pure, so it is tested without a session; `approvals.tsx` wires it to the hooks.
 *
 * It reads the CLI's own words and runs the CLI's own lines. It decides nothing the CLI
 * does not: the digest, the acknowledgements a refusal needs and its `--review` token are
 * all read off what the CLI printed, and the control plane still refuses a stale token.
 */

import type { OpenChanges, TargetRead } from '../types'

/** One `substrat` invocation inside a Bash command: its launcher, its arguments, and the
 *  directory a `cd` earlier in the same command moved to, if one did. */
export type SubstratCall = {
  readonly launcher: readonly string[];
  readonly args: readonly string[];
  readonly cd?: string;
  /**
   * What an assignment in front of the CLI (`SUBSTRAT_CP_URL=… substrat`, `env …`, an earlier `export …;`)
   * chose about where it acts. Never a credential.
   */
  readonly env?: { readonly cp?: string; readonly tenant?: string };
  /**
   * What the command chose that a line the pane writes cannot repeat, by NAME and never by value: a
   * `--token` or `SUBSTRAT_SERVICE_TOKEN` (a credential is never copied), `HOME` and the like (they pick
   * the stored login), an option of `env`.
   */
  readonly named?: readonly string[];
};

/** A refused promote, as the pane needs it to answer. */
export type PromoteRefusal = {
  readonly slug: string;
  readonly versionId: string;
  /** The `--ack-*` flags the refusal names, and no others. */
  readonly acks: readonly string[];
  /** The `--review` token the diffs were read with; null when the control plane gives none. */
  readonly review: string | null;
  /** Where the control plane was asked, read for certain or not at all. */
  readonly target: TargetRead;
  /** What the CLI printed, from the refusal on. */
  readonly text: string;
  /**
   * The review came from a CLI that works its answer out from the diffs it can show, and so says
   * nothing needs acknowledging of a version that adds a Durable Object class.
   */
  readonly mayMissChanges?: true;
};

const SEPARATORS = new Set(['&&', '||', ';', '|', '\n']);

/**
 * A shell command as its simple commands, each a list of words: quotes joined and removed,
 * split at `&&`, `||`, `;`, `|` and newlines. Not a shell parser: enough to find a
 * `substrat` call and its flags, which is all a tripwire needs.
 */
export function segments(command: string): string[][] {
  const out: string[][] = [[]];
  let word = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  const end = () => {
    if (inWord) out[out.length - 1]!.push(word);
    word = '';
    inWord = false;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < command.length) word += command[++i];
      else word += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
    } else if (c === '\\' && i + 1 < command.length) {
      word += command[++i];
      inWord = true;
    } else if (c === ' ' || c === '\t') {
      end();
    } else if (SEPARATORS.has(c) || (c === '&' && command[i + 1] === '&')) {
      end();
      if (c === '&' || (c === '|' && command[i + 1] === '|')) i++;
      out.push([]);
    } else {
      word += c;
      inWord = true;
    }
  }
  end();
  return out.filter((s) => s.length > 0);
}

/** `substrat`, `./node_modules/.bin/substrat`, `@substrat-run/cli`, `@substrat-run/cli@0.9`. */
function isCli(word: string): boolean {
  const base = word.slice(word.lastIndexOf('/') + 1);
  return base === 'substrat' || /^@substrat-run\/cli(@.*)?$/.test(word);
}

/** What may start a segment before the CLI: a package runner, its flags, `env` and assignments. */
const LAUNCHER_WORD = /^(npx|pnpm|npm|yarn|bunx|bun|exec|dlx|x|env|-{1,2}[\w-]+(=.*)?|[A-Za-z_][A-Za-z0-9_]*=.*)$/;

const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/;
/** The assignments that choose where the CLI acts; the pane writes them as options instead. */
const WHERE_ENV = new Set(['SUBSTRAT_CP_URL', 'SUBSTRAT_TENANT']);
/** The assignments that hand the CLI a credential or choose which stored login it finds. Never copied. */
const UNREPEATABLE_ENV = new Set(['SUBSTRAT_SERVICE_TOKEN', 'HOME', 'USERPROFILE']);
/** The options that choose where the CLI acts or as whom; one written before the CLI is not read. */
const ENVIRONMENT_OPTION = /^--(token|cp|tenant)(=|$)/;

/**
 * Every `substrat` call in a Bash command, in order. The CLI must start its segment, after
 * nothing but launcher words (`npx`, `pnpm exec`, `env X=1`), so an `echo` or a commit message
 * that mentions a flag is not a call. What the command chose about where the CLI acts, by an assignment
 * in front of it, in an `env` word or in an earlier `export`, is read into `env` and `named`; the
 * launcher the pane runs again keeps none of those words, so a credential is never kept or repeated.
 */
export function substratCalls(command: string): SubstratCall[] {
  const calls: SubstratCall[] = [];
  let cd: string | undefined;
  const assigned = new Map<string, string>();
  for (const words of segments(command)) {
    if (words[0] === 'cd' && words[1] !== undefined) {
      cd = cd !== undefined && !words[1].startsWith('/') ? `${cd}/${words[1]}` : words[1];
      continue;
    }
    const exported = words[0] === 'export' ? words.slice(1) : words;
    if (exported.length > 0 && exported.every((w) => ASSIGNMENT.test(w))) {
      for (const w of exported) assigned.set(ASSIGNMENT.exec(w)![1]!, ASSIGNMENT.exec(w)![2]!);
      continue;
    }
    if (words[0] === 'unset') {
      for (const w of words.slice(1)) assigned.delete(w);
      continue;
    }
    const at = words.findIndex(isCli);
    if (at === -1 || !words.slice(0, at).every((w) => LAUNCHER_WORD.test(w))) continue;

    const head = words.slice(0, at + 1);
    const env = new Map(assigned);
    const named = new Set<string>();
    const runner: string[] = [];
    const kept: string[] = [];
    head.forEach((w, i) => {
      const m = ASSIGNMENT.exec(w);
      if (i === at) runner.push(w);
      else if (m) {
        env.set(m[1]!, m[2]!);
        if (!WHERE_ENV.has(m[1]!) && !UNREPEATABLE_ENV.has(m[1]!)) kept.push(w);
      } else if (w === 'env') {
        // Re-added below when an assignment that does not choose where stays.
      } else if (ENVIRONMENT_OPTION.test(w)) named.add(`${w.split('=')[0]} written before the CLI`);
      else if (w.startsWith('-') && head[i - 1] === 'env') named.add('an option of env');
      else runner.push(w);
    });
    const args = words.slice(at + 1);
    if (args.some((a) => a === '--token' || a.startsWith('--token='))) named.add('--token');
    for (const name of UNREPEATABLE_ENV) if (env.has(name)) named.add(name);
    const cp = env.get('SUBSTRAT_CP_URL');
    const tenant = env.get('SUBSTRAT_TENANT');
    calls.push({
      launcher: kept.length > 0 ? ['env', ...kept, ...runner] : runner,
      args,
      ...(cd !== undefined ? { cd } : {}),
      ...(cp !== undefined || tenant !== undefined ? { env: { ...(cp !== undefined ? { cp } : {}), ...(tenant !== undefined ? { tenant } : {}) } } : {}),
      ...(named.size > 0 ? { named: [...named] } : {}),
    });
  }
  return calls;
}

/** The value an option has in a call's arguments, the way the CLI reads it: the first one, as `--name v` or `--name=v`. */
function optionIn(args: readonly string[], name: string): { readonly present: boolean; readonly value?: string } {
  const at = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (at === -1) return { present: false };
  const eq = args[at]!.indexOf('=');
  const value = eq !== -1 ? args[at]!.slice(eq + 1) : args[at + 1];
  return value === undefined || value.trim() === '' || (eq === -1 && value.startsWith('--')) ? { present: true } : { present: true, value };
}

/** A control-plane address as the CLI compares it: the origin and path, with no trailing slash. */
function planeKey(address: string): string | undefined {
  try {
    const u = new URL(address.includes('://') ? address : `https://${address}`);
    return `${u.origin.toLowerCase()}${u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '')}`;
  } catch {
    return undefined;
  }
}

/** The CLI states where it acts before a command that changes something: `authenticating with <as> at <url>`. */
const ANNOUNCED = /^authenticating with (browser session|service token)(?: \(workspace ([^)\n]+)\))? at (\S+)\s*$/m;

/**
 * Where a call acted, read for certain or not at all. The CLI's own words win: a command that
 * changes something prints `authenticating with … at <control plane>` before it acts, and a
 * `--cp`, `--tenant` or assignment the call carried must agree with it. Without that line, only an
 * explicit `--cp` or `SUBSTRAT_CP_URL` names the control plane; a call that named none acted on the
 * login's default, which the pane cannot tell from here. A credential the call carried, or one the CLI
 * says it used that is not a person's session, is never copied, so there is no target to run a line on.
 */
export function targetOf(call: SubstratCall, printed = ''): TargetRead {
  const no = (why: string): TargetRead => ({ kind: 'unknown', why });
  if (call.named && call.named.length > 0) return no(`the call chose ${call.named.join(', ')}, which the pane does not repeat`);

  const cpOption = optionIn(call.args, 'cp');
  const tenantOption = optionIn(call.args, 'tenant');
  if (cpOption.present && cpOption.value === undefined) return no('--cp has no value in the call');
  if (tenantOption.present && tenantOption.value === undefined) return no('--tenant has no value in the call');
  const stated = cpOption.value ?? call.env?.cp;
  const statedTenant = tenantOption.value ?? call.env?.tenant;

  const said = ANNOUNCED.exec(printed);
  if (said) {
    if (said[1] === 'service token') return no('the CLI acted with a service token, which the pane never copies');
    const cp = said[3]!.replace(/\/$/, '');
    if (stated !== undefined && planeKey(stated) !== planeKey(cp)) return no('the call names one control plane and the CLI printed another');
    const tenant = said[2]?.trim();
    if (statedTenant !== undefined && tenant !== undefined && statedTenant.trim() !== tenant) return no('the call names one workspace and the CLI printed another');
    return { kind: 'known', target: { cp, ...(tenant ? { tenant } : statedTenant ? { tenant: statedTenant.trim() } : {}) } };
  }
  if (stated === undefined) return no('the call named no control plane, and what the CLI printed does not say which one it used');
  if (planeKey(stated) === undefined) return no('the control plane the call names is not an address');
  return { kind: 'known', target: { cp: stated.replace(/\/$/, ''), ...(statedTenant ? { tenant: statedTenant.trim() } : {}) } };
}

/** The options that make a run act where `target` says, for a command that talks to a control plane. */
export function targetArgs(target: TargetRead | undefined): string[] {
  if (target?.kind !== 'known') return [];
  return ['--cp', target.target.cp, ...(target.target.tenant ? ['--tenant', target.target.tenant] : [])];
}

/** What the pane says a target is, for a person to read before pressing. */
export function targetText(target: TargetRead): string {
  return target.kind === 'known'
    ? `${target.target.cp}${target.target.tenant ? ` (workspace ${target.target.tenant})` : ''}`
    : target.why;
}

/** The flag that releases a database change without its safety copy (K-79): a person's choice, as an `--ack-*` is. */
const WITHOUT_COPY = '--without-copy';

/** The approval flags in one call's arguments: every `--ack-*`, `--without-copy`, and `--approve` on `plan`. */
export function approvalFlags(args: readonly string[]): string[] {
  const flags = args.filter((a) => a.startsWith('--ack-') || a.split('=')[0] === WITHOUT_COPY).map((a) => a.split('=')[0]!);
  if (args[0] === 'plan' && args.some((a) => a === '--approve' || a.startsWith('--approve='))) flags.unshift('--approve');
  return [...new Set(flags)];
}

/** Why the agent may not run this command, or undefined when it may. */
export function refusalFor(command: string): string | undefined {
  const flags = substratCalls(command).flatMap((c) => approvalFlags(c.args));
  if (flags.length === 0) return undefined;
  // The pane shows diffs to acknowledge, and a copy that failed is not one, so it has no button for it.
  if (flags.includes(WITHOUT_COPY)) {
    return (
      `${WITHOUT_COPY} releases a database change with no copy of the data, and that is the person's choice, not yours. ` +
      'Show them the refusal and the command it printed, and let them run it.'
    );
  }
  return (
    `${flags.join(', ')} ${flags.length === 1 ? 'is' : 'are'} the person's approval, not yours. ` +
    'The Substrat approvals pane shows what is being approved, with a button only they can press. ' +
    'Run the same command without the approval flags so the pane has it to show, then ask them to approve it there.'
  );
}

/** Flags of `substrat plan` that take a value, so the directory is not mistaken for one. */
const PLAN_VALUED = new Set(['--base', '--why', '--by', '--approve']);

/** The arguments that re-render a design gate the agent asked for: its directory and base,
 *  never `--json` (the pane shows the Markdown) and never an approval. */
export function planArgs(args: readonly string[]): string[] | undefined {
  if (args[0] !== 'plan') return undefined;
  const out = ['plan'];
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    if (PLAN_VALUED.has(a)) {
      if (a === '--base' && args[i + 1] !== undefined) out.push(a, args[i + 1]!);
      i++;
    } else if (a.startsWith('--base=')) {
      out.push(a);
    } else if (!a.startsWith('-')) {
      out.push(a);
    }
  }
  return out;
}

/** The digest a rendered concept delta names (`Digest \`…\``), or undefined for an empty one. */
export function digestIn(markdown: string): string | undefined {
  if (markdown.includes('_Nothing to approve')) return undefined;
  return /Digest `([0-9a-f]+)`/.exec(markdown)?.[1];
}

/** What both digest refusals say; the export-break refusal names its own flag. */
const NEEDS_ACK = 'acknowledge it explicitly';

/** How the CLI's last line on a refusal waiting for a person starts (#3194); it points at this pane. */
const WAITING = 'waiting for a person, not broken:';

const unquote = (s: string) => s.replace(/^["'`]|["'`.,;]+$/g, '');

const isPromote = ({ args }: SubstratCall) => args[0] === 'promote' || (args[0] === 'push' && args.includes('--promote'));

/** The app and version a promote was for: the diffs' header names the version; else its own `--version`; else the push. */
function promotedIn({ args }: SubstratCall, printed: string): { slug: string; versionId: string } | undefined {
  const versionId =
    /; promoting (\S+)\./.exec(printed)?.[1] ??
    (args[0] === 'promote' ? args[args.indexOf('--version') + 1] : undefined) ??
    /version (\S+) \(/.exec(printed)?.[1];
  const slug = args[0] === 'promote' && args[1] && !args[1].startsWith('-') ? args[1] : /✓ pushed (\S+?)\. version/.exec(printed)?.[1];
  return versionId && slug ? { slug: unquote(slug), versionId: unquote(versionId) } : undefined;
}

/**
 * The review to read for a promote refused because it renames the entitlement its installs hold
 * (#3721), or undefined for any other call. Both refusals, a tenant left without the new key and
 * more tenants than one promote reads, come before the diffs are judged and print neither them nor
 * a token, so the pane reads the whole review for that version instead. They share only the name of
 * the acknowledgement, which control-plane-api's `promote-entitlement-rename.test.ts` pins.
 */
export function renameReviewArgs(call: SubstratCall, printed: string): string[] | undefined {
  if (!isPromote(call) || !printed.includes('acknowledge.entitlementChange')) return undefined;
  const v = promotedIn(call, printed);
  return v && ['promote', v.slug, '--version', v.versionId, '--review-only', '--json'];
}

/**
 * A promote the control plane refused for want of a person's acknowledgement, read off the
 * call that asked for it and what the CLI printed. Undefined for anything else: a promote
 * that went through, one refused for another reason, or a call that was not a promote.
 */
export function promoteRefusalIn(call: SubstratCall, printed: string, announced = true): PromoteRefusal | undefined {
  if (!isPromote(call)) return undefined;
  const exportBreak = printed.includes('re-run with --ack-export-break');
  if (!printed.includes(NEEDS_ACK) && !exportBreak && !printed.includes('and --review ')) return undefined;

  const acks: string[] = [];
  if (printed.includes('changes the permission surface')) acks.push('--ack-permissions');
  if (printed.includes('changes migrations')) acks.push('--ack-migrations');
  if (exportBreak) acks.push('--ack-export-break');

  const v = promotedIn(call, printed);
  if (!v) return undefined;

  const token = /and --review (\S+)/.exec(printed)?.[1];
  const from = printed.indexOf('promote failed');
  return {
    ...v,
    acks,
    review: token ? unquote(token) : null,
    target: targetOf(call, announced ? printed : ''),
    text: (from === -1 ? printed : printed.slice(from))
      .split('\n')
      .filter((l) => !l.startsWith(WAITING))
      .join('\n')
      .trim(),
  };
}

/** The line the person's acknowledgement runs: exactly the flags the refusal named, its token, and where it was asked. */
export function promoteArgs(r: PromoteRefusal): string[] {
  return [...promoteWords(r), ...targetArgs(r.target)];
}

/** The same line without a target: what a person runs by hand when the pane cannot say where it would act. */
export function promoteWords(r: PromoteRefusal): string[] {
  return ['promote', r.slug, '--version', r.versionId, ...r.acks, ...(r.review ? ['--review', r.review] : [])];
}

/** The line the person's design-gate approval runs. */
export function approveArgs(plan: readonly string[], digest: string, by: string, why: string): string[] {
  return [...plan, '--approve', digest, '--by', by, '--why', why];
}

/** Where a call runs: the session's directory, moved by a `cd` in the same command. */
export function cwdFor(sessionCwd: string, cd: string | undefined): string {
  if (cd === undefined) return sessionCwd;
  return cd.startsWith('/') ? cd : `${sessionCwd.replace(/\/$/, '')}/${cd}`;
}

/**
 * A promote waiting for a person, read off `substrat promote --review-only --json`: the review
 * of the newest admitted version against what prod serves, whoever pushed it — a CI deploy on
 * merge included, which no call in this session ran. Undefined when nothing waits (a first
 * promotion asks nothing of a person, and a version prod already serves needs no promote) or
 * when the output is not that answer. `target` is where the run that answered acted.
 */
export function waitingPromoteIn(stdout: string, target: TargetRead): PromoteRefusal | undefined {
  let r: unknown
  try {
    r = JSON.parse(stdout)
  } catch {
    return undefined
  }
  const v = r as {
    slug?: unknown
    serving?: { versionId?: unknown } | null
    incoming?: { versionId?: unknown }
    needs?: unknown
    review?: unknown
    text?: unknown
    classes?: unknown
  }
  if (typeof v.slug !== 'string' || typeof v.incoming?.versionId !== 'string' || typeof v.text !== 'string') return undefined
  if (!v.serving || v.serving.versionId === v.incoming.versionId) return undefined
  if (!Array.isArray(v.needs) || !v.needs.every((f) => typeof f === 'string' && f.startsWith('--ack-'))) return undefined
  return {
    slug: v.slug,
    versionId: v.incoming.versionId,
    acks: v.needs as string[],
    review: typeof v.review === 'string' ? v.review : null,
    target,
    text: v.text,
    // A CLI that judges as the promote does always prints `classes`, null when it is not known.
    ...(v.classes === undefined ? { mayMissChanges: true as const } : {}),
  }
}

/** The vertical's slug a package.json declares (`substrat.slug`), or undefined: not a vertical. */
export function slugIn(packageJson: string): string | undefined {
  let pkg: unknown
  try {
    pkg = JSON.parse(packageJson)
  } catch {
    return undefined
  }
  const slug = (pkg as { substrat?: { slug?: unknown } } | null)?.substrat?.slug
  return typeof slug === 'string' && slug.trim() !== '' ? slug : undefined
}

/** The review `substrat review upload --json` stored: its id and state, or undefined for anything else. */
export function reviewUploadIn(stdout: string): { id: string; state: string } | undefined {
  let r: unknown
  try {
    r = JSON.parse(stdout)
  } catch {
    return undefined
  }
  if (typeof r !== 'object' || r === null) return undefined
  const v = r as { id?: unknown; state?: unknown }
  return typeof v.id === 'string' && typeof v.state === 'string' ? { id: v.id, state: v.state } : undefined
}

const CHECK_STATES = new Set(['success', 'failure', 'pending', 'none', 'unknown'])

/**
 * The open changes `substrat changes --json` answers: each pull request or studio chat branch
 * with its checks and preview, or, when none can be read, why. Undefined when the output is not
 * that answer (an older CLI, an error printed instead).
 */
export function changesIn(stdout: string): OpenChanges | undefined {
  let r: unknown
  try {
    r = JSON.parse(stdout)
  } catch {
    return undefined
  }
  if (typeof r !== 'object' || r === null) return undefined
  const v = r as { provider?: unknown; repository?: unknown; reason?: unknown; changes?: unknown }
  if (v.provider !== null && v.provider !== 'github' && v.provider !== 'artifacts') return undefined
  if (!Array.isArray(v.changes)) return undefined
  const str = (x: unknown) => (typeof x === 'string' ? x : null)
  const changes: OpenChanges['changes'][number][] = []
  for (const entry of v.changes as unknown[]) {
    if (typeof entry !== 'object' || entry === null) return undefined
    const c = entry as Record<string, unknown>
    const checks = c.checks as { state?: unknown; failing?: unknown } | undefined
    const preview = c.preview as { tag?: unknown; url?: unknown } | null | undefined
    if (typeof c.id !== 'string' || typeof c.title !== 'string' || typeof c.branch !== 'string') return undefined
    if (typeof checks !== 'object' || checks === null || !CHECK_STATES.has(checks.state as string) || !Array.isArray(checks.failing)) return undefined
    changes.push({
      id: c.id,
      title: c.title,
      branch: c.branch,
      url: str(c.url),
      checks: { state: checks.state as OpenChanges['changes'][number]['checks']['state'], failing: checks.failing.filter(f => typeof f === 'string') },
      preview: preview && typeof preview.tag === 'string' ? { tag: preview.tag, url: str(preview.url) } : null,
    })
  }
  return { provider: v.provider, repository: str(v.repository), reason: str(v.reason), changes }
}

/**
 * The control plane a stored login makes current, read off `substrat login --list --json` (a local
 * read): the active environment's address and its default workspace. Undefined when none is active
 * or the answer is not that list. A credential is never in that list, and none is read from it.
 */
export function loginDefaultIn(stdout: string): TargetRead | undefined {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const list = Array.isArray(data) ? data : (data as { environments?: unknown } | null)?.environments;
  if (!Array.isArray(list)) return undefined;
  const active = list.filter((e): e is { controlPlaneUrl: string; defaultTenant?: unknown; active?: unknown } => {
    return typeof e === 'object' && e !== null && (e as { active?: unknown }).active === true && typeof (e as { controlPlaneUrl?: unknown }).controlPlaneUrl === 'string';
  });
  if (active.length !== 1) return undefined;
  const cp = active[0]!.controlPlaneUrl.replace(/\/$/, '');
  if (planeKey(cp) === undefined) return undefined;
  const tenant = active[0]!.defaultTenant;
  return { kind: 'known', target: { cp, ...(typeof tenant === 'string' && tenant.trim() ? { tenant: tenant.trim() } : {}) } };
}
