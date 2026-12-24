import { PNPM_LOCKFILE_REQUIRED, type ProjectRepository } from '@substrat-run/contracts';
import type { SandboxLike } from '@substrat-run/builder-workspace/edge';
import { CommandFailedError, SourceBuildError } from './problem.js';

/** Binding slice from Cloudflare's Artifacts Workers API. No provider type leaks into projects. */
export interface ArtifactRepositories {
  create(name: string, opts: { setDefaultBranch: string }): Promise<{ name: string; remote: string }>;
  get(name: string): Promise<{
    info(): Promise<{ remote: string }>;
    createToken(scope: 'read' | 'write', ttl: number): Promise<{ plaintext: string }>;
    [Symbol.dispose](): void;
  }>;
}

export interface RepositoryAccess { remote: string; authorization: string }
export const shellQuote = (s: string): string => `'${s.replace(/'/g, `'"'"'`)}'`;

export async function repositoryAccess(
  artifacts: ArtifactRepositories,
  repository: ProjectRepository,
  scope: 'read' | 'write',
  github: (owner: string, repo: string, scope: 'read' | 'write') => Promise<{ remote: string; token: string }>,
  revoked?: AbortSignal,
): Promise<RepositoryAccess> {
  revoked?.throwIfAborted();
  if (repository.kind === 'github') {
    const access = await github(repository.owner, repository.repo, scope);
    return { remote: access.remote, authorization: `Basic ${btoa(`x-access-token:${access.token}`)}` };
  }
  const handle = await artifacts.get(repository.name);
  try {
    revoked?.throwIfAborted();
    const [info, token] = await Promise.all([handle.info(), handle.createToken(scope, 600)]);
    const remote = new URL(info.remote);
    if (remote.protocol !== 'https:' || !remote.hostname.endsWith('.artifacts.cloudflare.net') || remote.username || remote.password) {
      throw new Error('Artifacts returned an invalid Git remote');
    }
    return { remote: info.remote, authorization: `Bearer ${token.plaintext}` };
  } finally {
    handle[Symbol.dispose]();
  }
}

// A turn exposes only this Git operation to repository helpers. It can
// finish credential cleanup and acknowledge an already dispatched push.
export interface RepositorySandbox extends SandboxLike {
  runRepositoryGit?(access: RepositoryAccess, args: string[], cwd?: string): Promise<string>;
}

/** Credentials exist only for the Git invocation; never stored in remotes or build env. */
export async function repositoryGit(sb: RepositorySandbox, access: RepositoryAccess, args: string[], cwd?: string, revoked?: AbortSignal): Promise<string> {
  revoked?.throwIfAborted();
  if (sb.runRepositoryGit) return sb.runRepositoryGit(access, args, cwd);
  if (/[\r\n]/.test(access.authorization)) throw new Error('invalid repository credential');
  const file = `/tmp/substrat-git-${crypto.randomUUID()}`;
  try {
    await sb.writeFile(file, `Authorization: ${access.authorization}`);
    revoked?.throwIfAborted();
    const r = await sb.exec(
      `GIT_TERMINAL_PROMPT=0 git -c credential.helper= -c core.hooksPath=/dev/null -c http.extraHeader="$(cat ${shellQuote(file)})" ${args.map(shellQuote).join(' ')}`,
      cwd ? { cwd } : undefined,
    );
    // Git errors can include authenticated HTTP diagnostics. Do not propagate those logs.
    if (r.exitCode !== 0) throw new SourceBuildError('repository operation failed; check access and whether the branch changed');
    return r.stdout.trim();
  } finally {
    await sb.exec(`rm -f ${shellQuote(file)}`);
  }
}

export async function checkedExec(sb: SandboxLike, command: string, cwd?: string): Promise<string> {
  const r = await sb.exec(command, cwd ? { cwd } : undefined);
  if (r.exitCode !== 0) throw new CommandFailedError(`command failed: ${(r.stderr || r.stdout).slice(-6000)}`);
  return r.stdout.trim();
}

/** The push refuses this first; a studio revision and an older CLI reach only this one. */
export async function assertPnpmLockfile(sb: SandboxLike, root: string): Promise<void> {
  const r = await sb.exec('test -f pnpm-lock.yaml', { cwd: root });
  if (r.exitCode !== 0) throw new SourceBuildError(PNPM_LOCKFILE_REQUIRED);
}

/**
 * Open `branch` at `root`, refreshing a clean checkout from the remote. A local commit the remote
 * branch moved away from fails the refresh, unless `diverged` is `report`: then the checkout is
 * left as it is and this answers `diverged`, for the caller to settle (`checkoutBranch`).
 */
export async function checkoutRepository(sb: SandboxLike, access: RepositoryAccess, root: string, branch: string, opts: { diverged?: 'fail' | 'report' } = {}): Promise<'diverged' | void> {
  await checkedExec(sb, `git check-ref-format --branch ${shellQuote(branch)}`);
  const probe = await sb.exec(`test -d ${shellQuote(`${root}/.git`)}`);
  if (probe.exitCode === 0) {
    const dirty = await checkedExec(sb, 'git status --porcelain', root);
    if (dirty) return; // preserve edits; the eventual push detects a concurrent writer
    // The branch may not exist yet: a studio turn commits locally and pushes only when it
    // changed files, so an interview turn leaves the remote empty. Fetching it would fail.
    const refs = await repositoryGit(sb, access, ['ls-remote', '--heads', access.remote, `refs/heads/${branch}`], root);
    if (!refs) return;
    const head = await sb.exec('git rev-parse --verify HEAD', { cwd: root });
    if (head.exitCode !== 0) {
      // Another writer initialized the branch since this empty clone was opened.
      await repositoryGit(sb, access, ['fetch', access.remote, `refs/heads/${branch}`], root);
      await checkedExec(sb, `git -c core.hooksPath=/dev/null checkout -B ${shellQuote(branch)} FETCH_HEAD`, root);
      return;
    }
    await repositoryGit(sb, access, ['fetch', access.remote, `refs/heads/${branch}`], root);
    if (opts.diverged === 'report' && !(await isAncestor(sb, root, 'HEAD', 'FETCH_HEAD')) && !(await isAncestor(sb, root, 'FETCH_HEAD', 'HEAD'))) return 'diverged';
    await checkedExec(sb, 'git -c core.hooksPath=/dev/null merge --ff-only FETCH_HEAD', root);
    return;
  }
  await repositoryGit(sb, access, ['clone', '--no-checkout', access.remote, root]);
  // A new Artifacts repository has no branch yet. Only an empty repo may initialize one.
  const refs = await checkedExec(sb, 'git for-each-ref --format="%(refname)" refs/remotes', root);
  if (!refs) {
    await checkedExec(sb, `git checkout --orphan ${shellQuote(branch)}`, root);
  } else {
    await checkedExec(sb, `git -c core.hooksPath=/dev/null checkout -B ${shellQuote(branch)} ${shellQuote(`origin/${branch}`)}`, root);
  }
}

export async function saveRepository(sb: SandboxLike, access: RepositoryAccess, root: string, branch: string, revoked?: AbortSignal): Promise<string> {
  revoked?.throwIfAborted();
  const revision = await checkedExec(sb, 'git rev-parse HEAD', root);
  // Ordinary push is compare-and-swap against the remote's history, never force-push.
  await repositoryGit(sb, access, ['push', access.remote, `HEAD:refs/heads/${branch}`], root, revoked);
  return revision;
}

/** The remote branch's commit, or null when the remote has no such branch. */
export async function remoteTip(sb: SandboxLike, access: RepositoryAccess, root: string, branch: string): Promise<string | null> {
  const line = await repositoryGit(sb, access, ['ls-remote', '--heads', access.remote, `refs/heads/${branch}`], root);
  return line.split(/\s/)[0] || null;
}

async function isAncestor(sb: SandboxLike, root: string, a: string, b: string): Promise<boolean> {
  return (await sb.exec(`git merge-base --is-ancestor ${shellQuote(a)} ${shellQuote(b)}`, { cwd: root })).exitCode === 0;
}

/**
 * Whether a chat's stored work, read on commit `taken`, may be written over the checkout at `root`.
 * A restore makes the tree the snapshot's, so it is right only where the snapshot is the newer
 * tree: on the commit it was read on, or one before it. Over a later commit the checkout kept (a
 * turn's commit whose push was refused) it would revert that commit's edits and delete its new
 * files (#4693). A `taken` the checkout does not have went with a lost container, and the remote
 * tip is the commit it was made on; a snapshot without one predates the record.
 */
export async function restorableOnto(sb: SandboxLike, root: string, taken: string | undefined): Promise<boolean> {
  if (!taken) return true;
  const head = await sb.exec('git rev-parse -q --verify HEAD', { cwd: root });
  if (head.exitCode !== 0) return true;
  if ((await sb.exec(`git cat-file -e ${shellQuote(`${taken}^{commit}`)}`, { cwd: root })).exitCode !== 0) return true;
  return isAncestor(sb, root, head.stdout.trim(), taken);
}

/**
 * Present in a checkout's `.git` from the first step that replaces its tree until the chat's own
 * work is back on it. A process can stop at any step in between while the disk survives, and the
 * branch it was switching to may already be selected, so being on the branch is not being
 * prepared: while this is present, the next preparation starts the switch over (#4693).
 */
const PREPARING = '.git/substrat-preparing';

/**
 * What the marker holds: the chat branch being prepared, whether edits from a tree no chat owns
 * are carried into it, and a combine of that chat's recorded before it was published. Read from
 * an older marker (plain `switch` or `carry`, or empty), it names no branch.
 */
interface Mark { for?: string; carry?: boolean; pending?: Pending }

function markOf(text: string): Mark {
  const t = text.trim();
  if (t.startsWith('{')) {
    try {
      const m = JSON.parse(t) as Mark;
      if (typeof m.for === 'string') return m;
    } catch { /* unreadable: as an older marker */ }
  }
  return { carry: t === 'carry' };
}

const writeMark = (sb: SandboxLike, path: string, mark: Mark) => checkedExec(sb, `printf %s ${shellQuote(JSON.stringify(mark))} > ${path}`);

/**
 * The chat branch a stopped preparation still owes something only that chat can finish: edits
 * carried into it from a tree no chat owns, or a combine of its commit not yet published and told.
 * Another chat's preparation must not finish either under its own name, so the caller prepares
 * this chat first (then the switch away parks its tree as its work, as any switch does).
 */
export async function unfinishedPreparation(sb: SandboxLike, root: string): Promise<string | null> {
  const read = await sb.exec(`cat ${shellQuote(`${root}/${PREPARING}`)}`);
  if (read.exitCode !== 0) return null;
  const mark = markOf(read.stdout);
  return mark.for && (mark.carry || mark.pending) ? mark.for : null;
}

/** What a chat's preparation does around the checkout. Each must throw when it could not. */
export interface BranchPreparation {
  /** Save the unsaved work of the chat branch the checkout is leaving: it is discarded next. */
  park?: (from: string) => Promise<void>;
  /**
   * Put the chat's own saved work back on the tree the checkout just made; with `readOn`, only
   * work read on exactly that commit.
   */
  restore?: (readOn?: string) => Promise<void>;
  /**
   * Push `commit` to the remote branch `branch` with an ordinary push: a combine's merge to the
   * chat's own branch, or a commit set aside on a branch of its own. Without it, nothing is
   * combined and a diverged local commit stays checked out as it is.
   */
  publish?: (commit: string, branch: string) => Promise<void>;
  /** Tell the person how a commit of the chat's was combined with a start that moved on. */
  settled?: (outcome: Settled) => Promise<void>;
  /** The commit the chat's stored unsaved work was read on, if any. */
  workHead?: () => Promise<string | null>;
  /** The stored work went into a commit: drop the stored copy. */
  carried?: () => Promise<void>;
  /**
   * A combine settled, and the tree now holds what it was settled into: the chat's stored copy,
   * read on the commit before, is replaced with this tree. `only` when no remote branch holds the
   * tree's commit yet (its push failed), so the copy is what a lost container comes back from.
   */
  replaced?: (only: boolean) => Promise<void>;
}

/**
 * How a commit of the chat's was combined with a start that moved on: merged with it, or kept on
 * a branch of its own; `carried` when the chat's unsaved work went with it. `held` when that work
 * could not be committed, or the commit could not be set aside: nothing was combined, the commit
 * and the work stay as they were, and a later request tries again.
 */
export type Settled =
  | { how: 'merged'; carried: boolean }
  | { how: 'set-aside'; branch: string; carried: boolean }
  | { how: 'held'; why: 'work' | 'set-aside' };

/** The commit that takes a chat's unsaved work along with the local commit it was read on. */
export const CARRIED_WORK = 'Unsaved work in this chat, kept with its change';

/** Where a chat's local commit goes when its remote branch moved away from it and they conflict. */
export const setAsideBranch = (branch: string, commit: string): string => `${branch}-kept-${commit.slice(0, 12)}`;

/**
 * Put the checkout at `root` on a chat's branch. A chat works on a branch of its own, never on
 * the project's base, so a turn cannot reach the branch a deploy reads. A branch not pushed yet
 * starts from the base's tip, or empty when the base has no commit either. A local branch with a
 * commit that start lacks (its push refused, or not made yet) is kept. When the chat's own remote
 * branch moved away from it too, the two are merged, or, if they conflict, the local commit is
 * pushed to a branch of its own and the chat goes on from the remote branch: never discarded, never stuck.
 *
 * On the branch already, this is `checkoutRepository`: edits are kept and a moved remote is
 * fast-forwarded. Switching from another chat's branch with edits in the tree hands them to
 * `park` first, and then discards them, so one chat's unfinished work never lands in another's;
 * every switch ends with `restore`. A tree on a branch no chat owns (a project from before
 * chats, on its base) carries its edits over: the new branch starts at the same commit, so
 * nothing conflicts. Repeated after a stop at any step, the preparation gives the same tree as
 * one that never stopped (`PREPARING`). Returns the branch the checkout was on (null when it was
 * fresh or already on `branch`), and whether `branch` was started here from the base: a chat with
 * no commit of its own yet.
 */
export async function checkoutBranch(
  sb: SandboxLike,
  access: RepositoryAccess,
  root: string,
  branch: string,
  base: string,
  prepare: BranchPreparation = {},
): Promise<{ fresh: boolean; from: string | null; fromBase: boolean }> {
  for (const name of [branch, base]) await checkedExec(sb, `git check-ref-format --branch ${shellQuote(name)}`);
  const marker = shellQuote(`${root}/${PREPARING}`);
  const fresh = (await sb.exec(`test -d ${shellQuote(`${root}/.git`)}`)).exitCode !== 0;
  if (fresh) {
    // Cloned aside and moved in already marked: a stop before the move leaves no repository at
    // `root`, and one after it a marked one, never an unmarked clone with nothing checked out.
    const staging = `${root}.clone`;
    await checkedExec(sb, `rm -rf ${shellQuote(staging)}`);
    await repositoryGit(sb, access, ['clone', '--no-checkout', access.remote, staging]);
    await writeMark(sb, shellQuote(`${staging}/${PREPARING}`), { for: branch });
    await checkedExec(sb, `{ ! test -e ${shellQuote(root)} || rmdir ${shellQuote(root)}; } && mv ${shellQuote(staging)} ${shellQuote(root)}`);
  }
  const mark = fresh ? null : await sb.exec(`cat ${marker}`);
  const resumed = mark?.exitCode === 0;
  const current = fresh ? null : (await sb.exec('git symbolic-ref --short -q HEAD', { cwd: root })).stdout.trim() || null;
  // A local commit the remote branch moved away from is settled below, inside the marked switch,
  // so a merge stopped midway is undone and tried again rather than kept as the chat's edits.
  if (current === branch && !resumed && (await checkoutRepository(sb, access, root, branch, { diverged: 'report' })) !== 'diverged') {
    return { fresh: false, from: null, fromBase: false };
  }
  // A resumed switch parked whatever it was leaving before it marked the tree, so what the tree
  // holds now is its own half-made work: discarded, never parked into the chat it was opening.
  // Unless the marker says `carry`: edits from a branch no chat owns, which are nowhere else.
  const dirty = !fresh && !resumed && !!(await checkedExec(sb, 'git status --porcelain', root));
  const chatTree = current?.startsWith(CHAT_BRANCH_PREFIX) ?? false;
  const was = resumed ? markOf(mark!.stdout) : null;
  // Carried edits stay carried whichever chat now opens: they are nowhere else (the caller
  // finishes a carry into a chat that still exists under that chat, unfinishedPreparation).
  const carry = was ? was.carry === true : dirty && !chatTree;
  // A combine of this chat's stopped between recording its result and publishing it: finished
  // first. One of another chat's is never finished here: that chat's own preparation does it.
  let settled: { outcome: Settled; published: boolean } | null = null;
  const pending = was?.for === branch ? was.pending : undefined;
  if (pending) {
    const published = await publishPending(pending, prepare);
    // A set-aside not published is made again below; a merge is the tree's either way.
    if (published || pending.outcome.how === 'merged') settled = { outcome: pending.outcome, published };
  }
  if (dirty && chatTree) await prepare.park?.(current!);
  if (!fresh && (!resumed || was!.for !== branch)) await writeMark(sb, marker, { for: branch, ...(carry ? { carry } : {}) });
  if (!fresh && !carry) {
    await checkedExec(sb, 'if git rev-parse -q --verify HEAD >/dev/null; then git -c core.hooksPath=/dev/null reset -q --hard; else git read-tree --empty; fi && git clean -fdq', root);
  }
  const local = (await sb.exec(`git rev-parse -q --verify ${shellQuote(`refs/heads/${branch}`)}`, { cwd: root })).stdout.trim() || null;
  const start = (await remoteTip(sb, access, root, branch)) ? branch : (await remoteTip(sb, access, root, base)) ? base : null;
  if (start) await repositoryGit(sb, access, ['fetch', access.remote, `refs/heads/${start}`], root);
  const keep = local !== null && (!start || !(await isAncestor(sb, root, local, 'FETCH_HEAD')));
  if (keep || start) {
    // A commit of the chat's that the checkout must combine with FETCH_HEAD, not just leave:
    // - kept, but the chat's own remote branch moved too (a push refused);
    // - the commit the chat's stored work was read on, which start moved on from (another writer,
    //   or the base). A full tree read on one commit cannot be written over a later one, so the
    //   work goes in as a commit on the one it was read on. Not when a later commit of the chat's
    //   own already holds it: every turn and editor save commits the whole tree.
    let combine: string | null = null;
    if (start && !carry && prepare.publish) {
      if (keep) {
        if (start === branch && !(await isAncestor(sb, root, 'FETCH_HEAD', local!))) combine = local;
      } else {
        const read = await prepare.workHead?.();
        if (read && (local === null || local === read) && (await sb.exec(`git cat-file -e ${shellQuote(`${read}^{commit}`)}`, { cwd: root })).exitCode === 0
          && !(await isAncestor(sb, root, 'FETCH_HEAD', read))) combine = read;
      }
    }
    if (combine) {
      settled = await combineWithStart(sb, root, branch, combine, marker, prepare);
    } else {
      await checkedExec(sb, `git -c core.hooksPath=/dev/null checkout -B ${shellQuote(branch)} ${keep ? shellQuote(local!) : 'FETCH_HEAD'}`, root);
    }
  } else {
    // Named, not `checkout --orphan`: a resumed switch can be on this unborn branch already. An
    // orphan keeps the old branch's files staged; an empty base starts empty.
    await checkedExec(sb, `git symbolic-ref HEAD ${shellQuote(`refs/heads/${branch}`)} && git read-tree --empty && git clean -fdq`, root);
  }
  // Settled, the chat's work went into what was settled: restored again it would revert that, and
  // the stored copy, read before, is replaced with the tree, so no reader is served the old files.
  const outcome = settled?.outcome ?? null;
  if (!outcome || outcome.how === 'held') await prepare.restore?.();
  else await prepare.replaced?.(!settled!.published);
  await checkedExec(sb, `rm -f ${marker}`);
  // Started from the base, unless a commit of the chat's went into the tree: its work merged with
  // the base, or kept on its own commit because it could not be set aside.
  const ownCommit = outcome?.how === 'merged' || (outcome?.how === 'held' && outcome.why === 'set-aside');
  return { fresh, from: current, fromBase: !keep && start !== branch && !ownCommit };
}

/** A combine that still has to be made durable and told, recorded in the marker first. */
interface Pending { commit: string; ref: string; outcome: Exclude<Settled, { how: 'held' }> }

/**
 * Push a combine's result, then tell the person, then drop the stored copy of the work it carries:
 * in that order, so the copy goes only once a branch on the remote holds the work. Repeated by the
 * next preparation when a stop came in between (the marker holds it). False when the push failed.
 */
async function publishPending(pending: Pending, prepare: BranchPreparation): Promise<boolean> {
  try {
    await prepare.publish!(pending.commit, pending.ref);
  } catch (err) {
    console.error('chat.combine.unpublished', { ref: pending.ref }, err);
    return false;
  }
  await prepare.settled?.(pending.outcome);
  if (pending.outcome.carried) await prepare.carried?.();
  return true;
}

/**
 * Combine `from`, a commit of the chat's, with FETCH_HEAD, and leave `branch` on the result. The
 * chat's unsaved work read on `from` is committed onto it first, so it goes into the merge or onto
 * the kept branch, rather than staying in a stored copy no later tree takes back. Then: nothing to
 * combine, FETCH_HEAD is taken; otherwise an ordinary merge, pushed to the chat's branch (a fast
 * forward of FETCH_HEAD), and when that conflicts the commit is pushed to a branch of its own and
 * the chat goes on from FETCH_HEAD. The stored copy of the work goes only once a push holds it.
 * Work that cannot be committed, or a commit that cannot be set aside, holds it all: the chat
 * stays on its commit and opens as it is, and a later request tries again. Runs inside the marked
 * switch, so a stop anywhere is undone and repeated, and a recorded `Pending` finished.
 */
async function combineWithStart(sb: SandboxLike, root: string, branch: string, from: string, marker: string, prepare: BranchPreparation): Promise<{ outcome: Settled; published: boolean } | null> {
  const git = 'git -c core.hooksPath=/dev/null -c user.name=Substrat -c user.email=builder@substrat.invalid';
  const held = async (outcome: Settled) => { await prepare.settled?.(outcome); return { outcome, published: false }; };
  await checkedExec(sb, `git -c core.hooksPath=/dev/null checkout -B ${shellQuote(branch)} ${shellQuote(from)}`, root);
  let tip = from;
  // A stop after the work was committed: it went with the commit already.
  let carried = (await checkedExec(sb, `git log -1 --format=%s ${shellQuote(from)}`, root)) === CARRIED_WORK;
  try {
    await prepare.restore?.(from);
    if (await checkedExec(sb, 'git status --porcelain', root)) {
      await checkedExec(sb, `git add -A && ${git} commit -q -m ${shellQuote(CARRIED_WORK)}`, root);
      tip = await checkedExec(sb, 'git rev-parse HEAD', root);
      carried = true;
    }
  } catch (err) {
    console.error('chat.combine.held', { branch }, err);
    await checkedExec(sb, `git -c core.hooksPath=/dev/null reset -q --hard ${shellQuote(from)} && git clean -fdq`, root);
    return held({ how: 'held', why: 'work' });
  }
  if (await isAncestor(sb, root, tip, 'FETCH_HEAD')) {
    await checkedExec(sb, `git -c core.hooksPath=/dev/null checkout -B ${shellQuote(branch)} FETCH_HEAD`, root);
    return null;
  }
  const record = (pending: Pending) => writeMark(sb, marker, { for: branch, pending });
  const merged = await sb.exec(`${git} merge --no-ff --no-edit -m ${shellQuote(`Merge the remote ${branch}`)} FETCH_HEAD`, { cwd: root });
  if (merged.exitCode === 0) {
    const pending: Pending = { commit: await checkedExec(sb, 'git rev-parse HEAD', root), ref: branch, outcome: { how: 'merged', carried } };
    await record(pending);
    // Unpushed, the merge holds the work here only: told all the same.
    const published = await publishPending(pending, prepare);
    if (!published) await prepare.settled?.(pending.outcome);
    return { outcome: pending.outcome, published };
  }
  await checkedExec(sb, 'git merge --abort', root);
  const pending: Pending = { commit: tip, ref: setAsideBranch(branch, tip), outcome: { how: 'set-aside', branch: setAsideBranch(branch, tip), carried } };
  await record(pending);
  if (!(await publishPending(pending, prepare))) {
    // Refused (no write access, say): the chat stays on its own commit and still opens.
    await writeMark(sb, marker, { for: branch });
    return held({ how: 'held', why: 'set-aside' });
  }
  await checkedExec(sb, `git -c core.hooksPath=/dev/null checkout -B ${shellQuote(branch)} FETCH_HEAD`, root);
  return { outcome: pending.outcome, published: true };
}

/** Every chat branch starts with this; the base never does. */
export const CHAT_BRANCH_PREFIX = 'builder/';

export type MergeResult =
  | { ok: true; revision: string; how: 'fast-forward' | 'merge' | 'up-to-date' }
  | { ok: false; reason: 'uncommitted' | 'conflict' | 'gates'; detail: string };

/**
 * Bring the chat branch checked out at `root` into `base`. A chat that only adds to the base
 * moves it forward. One the base moved away from is merged with it here, on the chat's branch,
 * and the base moves only when `gates` passes the merged tree (it answers null, or the red
 * report): a conflict or a red gate leaves both branches where they were. Both pushes are the
 * ordinary compare-and-swap, so a base that moved meanwhile refuses rather than being
 * overwritten.
 */
export async function mergeIntoBase(
  sb: SandboxLike,
  access: RepositoryAccess,
  root: string,
  branch: string,
  base: string,
  gates: () => Promise<string | null>,
): Promise<MergeResult> {
  if (await checkedExec(sb, 'git status --porcelain', root)) {
    return { ok: false, reason: 'uncommitted', detail: 'this chat has uncommitted changes; let its turn finish first' };
  }
  const head = await checkedExec(sb, 'git rev-parse HEAD', root);
  if (!(await remoteTip(sb, access, root, base))) {
    await repositoryGit(sb, access, ['push', access.remote, `HEAD:refs/heads/${base}`], root);
    return { ok: true, revision: head, how: 'fast-forward' };
  }
  await repositoryGit(sb, access, ['fetch', access.remote, `refs/heads/${base}`], root);
  const tip = await checkedExec(sb, 'git rev-parse FETCH_HEAD', root);
  if (await isAncestor(sb, root, head, tip)) return { ok: true, revision: tip, how: 'up-to-date' };
  if (await isAncestor(sb, root, tip, head)) {
    await repositoryGit(sb, access, ['push', access.remote, `HEAD:refs/heads/${base}`], root);
    return { ok: true, revision: head, how: 'fast-forward' };
  }
  const merge = await sb.exec(
    `git -c core.hooksPath=/dev/null -c user.name=Substrat -c user.email=builder@substrat.invalid merge --no-ff --no-edit -m ${shellQuote(`Merge ${base} into ${branch}`)} FETCH_HEAD`,
    { cwd: root },
  );
  if (merge.exitCode !== 0) {
    const files = (await sb.exec('git diff --name-only --diff-filter=U', { cwd: root })).stdout.trim().split('\n').filter(Boolean);
    await checkedExec(sb, 'git merge --abort', root);
    return { ok: false, reason: 'conflict', detail: `${base} changed the same lines as this chat${files.length ? ` in ${files.join(', ')}` : ''}; ask the chat to bring in ${base} and resolve them` };
  }
  const red = await gates();
  if (red !== null) {
    await checkedExec(sb, `git -c core.hooksPath=/dev/null reset -q --hard ${shellQuote(head)}`, root);
    return { ok: false, reason: 'gates', detail: `merged with ${base}, the project fails its checks; nothing was merged:\n${red}` };
  }
  await repositoryGit(sb, access, ['push', access.remote, `HEAD:refs/heads/${branch}`], root);
  await repositoryGit(sb, access, ['push', access.remote, `HEAD:refs/heads/${base}`], root);
  return { ok: true, revision: await checkedExec(sb, 'git rev-parse HEAD', root), how: 'merge' };
}
