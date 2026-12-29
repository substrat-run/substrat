/**
 * The Substrat pane (`/substrat`): the dashboard's work for one vertical, condensed beside the
 * chat, so a person building in Claude rarely has to leave it. Five tabs:
 *
 *   - **Overview**: what waits for the person (a design gate, a promote to acknowledge), what
 *     prod serves and what failed there lately, the live app's traffic, and quick links to the
 *     project's own files.
 *   - **Changes**: the open pull requests or studio chats with their checks and previews, every
 *     branch of the repository against its base, and the writes a person does by hand: merge,
 *     close, delete a branch. Or ask Claude to fix the checks or open the pull request.
 *   - **Deploys**: prod, the newest versions and how their admission went, the live previews.
 *   - **People** and **Settings**: the live app's members and open invites, its environment and
 *     hostnames, as the dashboard reads them. To read, not to change: a change is the dashboard's.
 *
 * It began as the approvals mod (#3146), and that part holds as it was: the design gate and the
 * promote checkpoints are approved by the person in the pane, not by flags the agent types.
 *
 *   - a Bash call that passes `plan --approve` or an `--ack-*` flag is refused, with the reason;
 *   - a `substrat plan`, or a promote refused for want of an acknowledgement, opens the pane
 *     with what the CLI printed;
 *   - the pane's buttons run the exact CLI line (the digest shown, or the flags the refusal
 *     named and its `--review` token), and hand the outcome back to the agent.
 *
 * A tripwire, not a boundary: the agent could still script around it. What holds is the control
 * plane's review token (#2333) and CI. Without mods the plugin works as before.
 *
 * Everything it reads comes from the `substrat` CLI (`status`, `changes`, `promote
 * --review-only`, each with `--json`, and `dashboard` for the live app) and from the repository
 * itself (`git`); a GitHub pull request is merged or closed with the person's own `gh`. Nothing
 * here holds a credential.
 */
import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine } from 'claude-code'
import type { Register } from 'claude-code'

import type { Branch, ChangeAction, Launch, Live, OpenChanges, PaneStatus, Tab, TargetRead } from '../types'
import {
  approveArgs,
  changesIn,
  cwdFor,
  digestIn,
  planArgs,
  loginDefaultIn,
  promoteArgs,
  promoteWords,
  promoteRefusalIn,
  refusalFor,
  renameReviewArgs,
  reviewUploadIn,
  slugIn,
  substratCalls,
  targetArgs,
  targetOf,
  targetText,
  waitingPromoteIn,
} from './approvals-parse'
import {
  MERGE_LABEL,
  QUICK_FILES,
  appsIn,
  baseIn,
  branchesIn,
  dashboardProblem,
  deletableBranch,
  docMarkdown,
  failurePrompt,
  fileHref,
  fixChecksPrompt,
  mergeMethodIn,
  modelViewIn,
  movesRemote,
  openPrPrompt,
  peopleIn,
  prNumber,
  refFormat,
  settingsIn,
  statusIn,
  trafficIn,
} from './pane-parse'

const PANE = 'substrat'
const TITLE = 'Substrat'
const DOC_PANE = 'substrat-doc'
/** The pane's name before it held more than approvals; kept so the old command still opens it. */
const LEGACY = 'substrat-approvals'
const DASHBOARD = 'https://app.substrat.net'

// Change a tag when its value's fields change: it declines what an earlier version stored.
const plan = atom({ plugin: 'substrat', key: 'plan' } as const, null, { shape: 'plan-1' })
const promote = atom({ plugin: 'substrat', key: 'promote' } as const, null, { shape: 'promote-2' })
const review = atom({ plugin: 'substrat', key: 'review' } as const, null, { shape: 'review-1' })
const changes = atom({ plugin: 'substrat', key: 'changes' } as const, null, { shape: 'changes-1' })
const tab = atom({ plugin: 'substrat', key: 'tab' } as const, 'overview', { shape: 'tab-1' })
const status = atom({ plugin: 'substrat', key: 'status' } as const, null, { shape: 'status-1' })
const branches = atom({ plugin: 'substrat', key: 'branches' } as const, null, { shape: 'branches-1' })
const mergeMethod = atom({ plugin: 'substrat', key: 'mergeMethod' } as const, null, { shape: 'merge-method-1' })
const action = atom({ plugin: 'substrat', key: 'action' } as const, null, { shape: 'action-1' })
const doc = atom({ plugin: 'substrat', key: 'doc' } as const, null, { shape: 'doc-1' })
const refreshedAt = atom({ plugin: 'substrat', key: 'refreshedAt' } as const, null, { shape: 'refreshed-1' })
const files = atom({ plugin: 'substrat', key: 'files' } as const, null, { shape: 'files-1' })
const live = atom({ plugin: 'substrat', key: 'live' } as const, null, { shape: 'live-1' })

/** A CLI run can wait on the control plane; a promote applies migrations. */
const RUN_MS = 300_000
/** A git or gh call the pane makes on the person's behalf. */
const GIT_MS = 60_000
/** How often the open pane reads everything again. */
const REFRESH_MS = 60_000
/** The most of a project file the doc tab draws. */
const DOC_CHARS = 60_000

const IDLE = { kind: 'idle' } as const
const RUNNING = { kind: 'running' } as const
const failed = (message: string) => ({ kind: 'failed', message }) as const
const outputOf = (r: { stdout: string; stderr: string }) => [r.stdout, r.stderr].filter(s => s.trim()).join('\n').trim()
const tail = (text: string, lines = 12) => text.split('\n').slice(-lines).join('\n')
const short = (id: string) => (id.length > 12 ? `${id.slice(0, 10)}…` : id)
const day = (iso: string) => iso.slice(0, 10)
const CHECKS: Record<OpenChanges['changes'][number]['checks']['state'], string> = {
  success: 'checks pass',
  failure: 'checks fail',
  pending: 'checks running',
  none: 'no checks',
  unknown: 'checks unknown',
}
/** One change's checks and preview, as the pane prints them under its title. */
const changeLine = (ch: OpenChanges['changes'][number]) =>
  `${CHECKS[ch.checks.state]}${ch.checks.failing.length > 0 ? `: ${ch.checks.failing.join(', ')}` : ''}${ch.preview ? ` · preview ${ch.preview.url ?? ch.preview.tag}` : ''}`
const TABS: readonly { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'changes', label: 'Changes' },
  { id: 'deploys', label: 'Deploys' },
  { id: 'people', label: 'People' },
  { id: 'settings', label: 'Settings' },
]
/** The window the live traffic line covers. */
const TRAFFIC_HOURS = 24

/** Shows a design gate: kept who and why if it is the same gate, then rendered fresh. */
async function showPlan($: Engine, launch: Launch, args: string[]) {
  const before = await read($, plan)
  const same = before !== null && before.plan.join(' ') === args.join(' ') && before.launch.cwd === launch.cwd
  const by = same ? before.by : await gitName($, launch.cwd)
  await update($, plan, () => ({
    launch,
    plan: args,
    markdown: null,
    digest: null,
    by,
    why: same ? before.why : '',
    status: IDLE,
  }))
  await update($, tab, () => 'overview' as const)
  void $.ui.open({ id: PANE, title: TITLE })
  await renderPlan($)
}

async function gitName($: Engine, cwd: string) {
  try {
    const r = await $.process.run(['git', 'config', 'user.name'], { cwd })
    return r.exitCode === 0 ? r.stdout.trim() : ''
  } catch {
    return ''
  }
}

/** Runs `substrat plan` as the agent did, so what the person reads is the CLI's own output. */
async function renderPlan($: Engine) {
  const p = await read($, plan)
  if (!p) return
  try {
    const r = await $.process.run([...p.launch.launcher, ...p.plan], { cwd: p.launch.cwd, timeoutMs: RUN_MS })
    await update($, plan, cur =>
      cur === null
        ? null
        : r.exitCode === 0
          ? { ...cur, markdown: r.stdout, digest: digestIn(r.stdout) ?? null, status: IDLE }
          : { ...cur, status: failed(outputOf(r) || `substrat plan exited ${r.exitCode}`) },
    )
  } catch (err) {
    await update($, plan, cur => (cur === null ? null : { ...cur, status: failed(String(err)) }))
  }
}

async function approvePlan($: Engine) {
  const p = await read($, plan)
  if (!p?.digest || !p.by.trim() || !p.why.trim()) return
  await update($, plan, cur => (cur === null ? null : { ...cur, status: RUNNING }))
  try {
    const r = await $.process.run([...p.launch.launcher, ...approveArgs(p.plan, p.digest, p.by.trim(), p.why.trim())], {
      cwd: p.launch.cwd,
      timeoutMs: RUN_MS,
    })
    if (r.exitCode !== 0) {
      await update($, plan, cur => (cur === null ? null : { ...cur, status: failed(outputOf(r)) }))
      // The delta moved since it was shown: show the new one, never approve it unseen.
      if (/the delta is now/.test(r.stderr)) await renderPlan($)
      return
    }
    await update($, plan, () => null)
    $.ui.toast('Design gate approved')
    void $.prompt.submit({
      text: `I approved the design gate in the Substrat pane (digest ${p.digest}, because: ${p.why.trim()}).\n\n${tail(outputOf(r))}`,
    })
  } catch (err) {
    await update($, plan, cur => (cur === null ? null : { ...cur, status: failed(String(err)) }))
  }
}

/**
 * How the pane starts the CLI when it asks on its own: as the agent last started it in this
 * session, else the published CLI. What it reads is the control plane's, so any CLI that knows
 * the `--json` answers gives the same one.
 */
let lastLauncher: readonly string[] = ['npx', '--yes', '@substrat-run/cli@latest']
/**
 * Where the agent's last call to the CLI acted, when that was read for certain. The pane's own
 * runs go there, so what it shows and what it runs come from the control plane the agent was
 * working against, not from the login's default.
 */
let lastTarget: { readonly target: TargetRead; readonly cwd: string } | undefined
/** Where the pane's last read of its own acted, for the footer: the person sees which plane the lists come from. */
let reading: TargetRead | undefined

/** What an unrelated run could not decide: no call named a control plane and no login says which is current. */
const NO_TARGET: TargetRead = { kind: 'unknown', why: 'no control plane is named, and the stored login does not say which is current' }

/**
 * Where the pane's own runs act: the last call's target, else the active stored login's control
 * plane (`login --list --json`, local, no network). Unknown when neither says.
 */
async function paneTarget($: Engine, launcher: readonly string[], cwd: string): Promise<TargetRead> {
  // Only the last call's answer, and only in the directory it was made in: a login or another folder since
  // makes it a guess, and the login is asked again.
  if (lastTarget?.cwd === cwd && lastTarget.target.kind === 'known') return lastTarget.target
  try {
    const r = await $.process.run([...launcher, 'login', '--list', '--json'], { cwd, timeoutMs: RUN_MS })
    return (r.exitCode === 0 ? loginDefaultIn(r.stdout) : undefined) ?? NO_TARGET
  } catch {
    return NO_TARGET
  }
}

/** How the pane starts a run of its own in `cwd`, with the target it acts on. */
async function paneLaunch($: Engine, cwd?: string): Promise<Launch> {
  const dir = cwd ?? (await $.session.cwd())
  return { launcher: lastLauncher, cwd: dir, target: await paneTarget($, lastLauncher, dir) }
}

/** Counts `checkChanges` starts, so an answer that arrives after a newer refresh began is dropped. */
let changesGeneration = 0
/** The refresh under way, so a timer tick, a button and a push do not start three at once. */
let refreshing: Promise<void> | null = null
/** The open pane's refresh timer; null while the pane is closed. */
let ticker: { cancel(): void } | null = null
/**
 * Whether this session registered `/substrat` itself. A `substrat` skill (the design flow,
 * which every scaffolded vertical carries) owns the name where it exists, and the engine refuses
 * the registration; the pane then takes only a bare `/substrat` inside a vertical.
 */
let ownsSubstrat = false

/**
 * Reads everything the pane shows again: the vertical's status and open changes from the
 * control plane, a promote waiting in prod, and the repository's branches. `fetch` also asks
 * `origin` first, which the timer does not: a fetch every minute would take git's lock from under
 * the agent's own git calls.
 */
async function refresh($: Engine, opts: { fetch?: boolean } = {}) {
  if (refreshing) return refreshing
  refreshing = (async () => {
    const cwd = await $.session.cwd()
    const launch = await paneLaunch($, cwd)
    if (opts.fetch) await fetchOrigin($, cwd)
    await Promise.all([checkStatus($, launch), checkChanges($, launch), checkBranches($, cwd), checkFiles($, cwd)])
    await checkLive($, launch)
    // Together with the time: the footer says where the lists on screen were read from, not where the last run began.
    reading = launch.target
    await update($, refreshedAt, () => new Date().toISOString())
  })().finally(() => {
    refreshing = null
  })
  return refreshing
}

/** Runs `substrat dashboard <path>`: its stdout, or why it gave nothing. */
async function dashboardRead($: Engine, launch: Launch, path: string): Promise<{ stdout: string } | { problem: string }> {
  try {
    const r = await $.process.run([...launch.launcher, 'dashboard', path, ...targetArgs(launch.target)], { cwd: launch.cwd, timeoutMs: RUN_MS })
    return r.exitCode === 0 ? { stdout: r.stdout } : { problem: dashboardProblem(outputOf(r)) }
  } catch (err) {
    return { problem: dashboardProblem(String(err)) }
  }
}

/** The live read under way, so a tab switch during a refresh does not start a second one. */
let liveReading: Promise<void> | null = null

/**
 * The live app behind this vertical, as the dashboard reads it with the CLI's login: which of the
 * team's apps runs it (asked once, and again after a problem), its traffic on every refresh, and
 * its people or settings only while that tab is showing, so the minute's refresh starts one more
 * CLI run, not four. Quiet where `status` found no vertical.
 */
async function checkLive($: Engine, launch: Launch) {
  if (liveReading) return liveReading
  liveReading = (async () => {
    const slug = (await read($, status))?.slug
    if (!slug) return
    const before = await read($, live)
    let apps = before?.apps ?? []
    if (before === null || before.problem !== null || apps.length === 0) {
      const r = await dashboardRead($, launch, 'apps')
      if ('problem' in r) return void (await update($, live, () => ({ ...EMPTY_LIVE, problem: r.problem })))
      apps = appsIn(r.stdout, slug) ?? []
      if (apps.length === 0) {
        return void (await update($, live, () => ({ ...EMPTY_LIVE, problem: `No app of this team runs ${slug} yet. Install it from the dashboard.` })))
      }
    }
    const appId = apps.find(a => a.id === before?.appId)?.id ?? apps[0]!.id
    const sameApp = before?.appId === appId
    const on = await read($, tab)
    const [traffic, people, env, hosts] = await Promise.all([
      dashboardRead($, launch, `apps/${appId}/traffic?hours=${TRAFFIC_HOURS}`),
      on === 'people' ? dashboardRead($, launch, `apps/${appId}/members`) : null,
      on === 'settings' ? dashboardRead($, launch, `apps/${appId}/env`) : null,
      on === 'settings' ? dashboardRead($, launch, `apps/${appId}/hostnames`) : null,
    ])
    const problem = [traffic, people, env, hosts].find((x): x is { problem: string } => x !== null && 'problem' in x)?.problem ?? null
    const out = (x: { stdout: string } | { problem: string } | null) => (x && 'stdout' in x ? x.stdout : undefined)
    await update($, live, () => ({
      apps,
      appId,
      traffic: (out(traffic) !== undefined ? trafficIn(out(traffic)!) : undefined) ?? (sameApp ? (before?.traffic ?? null) : null),
      people: (out(people) !== undefined ? peopleIn(out(people)!) : undefined) ?? (sameApp ? (before?.people ?? null) : null),
      settings:
        (out(env) !== undefined ? settingsIn(out(env)!, out(hosts) ?? '') : undefined) ?? (sameApp ? (before?.settings ?? null) : null),
      problem,
    }))
  })().finally(() => {
    liveReading = null
  })
  return liveReading
}

const EMPTY_LIVE: Live = { apps: [], appId: null, traffic: null, people: null, settings: null, problem: null }

/** The live read alone, for a tab that needs it now rather than at the next minute. */
async function readLiveNow($: Engine) {
  await checkLive($, await paneLaunch($))
}

async function showTab($: Engine, id: Tab) {
  await update($, tab, () => id)
  if (id === 'people' || id === 'settings') await readLiveNow($)
}

async function chooseApp($: Engine, appId: string) {
  await update($, live, cur => (cur === null ? null : { ...cur, appId, traffic: null, people: null, settings: null }))
  await readLiveNow($)
}

/** The older name of `refresh` for one button's worth: the control plane only. */
const checkPlane = ($: Engine) => refresh($)

/** Opens the pane on a tab and keeps it fresh while it is open. */
async function openPane($: Engine, on?: Tab) {
  if (on) await update($, tab, () => on)
  await $.ui.open({ id: PANE, title: TITLE })
  ticker ??= $.clock.every(REFRESH_MS, () => void refresh($))
  await refresh($, { fetch: true })
}

async function fetchOrigin($: Engine, cwd: string) {
  try {
    await $.process.run(['git', 'fetch', '--prune', '--quiet', 'origin'], { cwd, timeoutMs: GIT_MS })
  } catch {
    // No git, no network or no origin: the branches are what the clone already knows.
  }
}

/**
 * The vertical at a glance (`substrat status --json`). When a promote waits there, the review
 * behind it is read too (`promote --review-only`), so the pane can show its diffs and the
 * Acknowledge button. A CLI too old to answer `status --json` still gets the waiting promote.
 */
async function checkStatus($: Engine, launch: Launch) {
  let read_: PaneStatus | undefined
  try {
    const r = await $.process.run([...launch.launcher, 'status', '--json', ...targetArgs(launch.target)], { cwd: launch.cwd, timeoutMs: RUN_MS })
    read_ = r.exitCode === 0 ? statusIn(r.stdout) : undefined
  } catch {
    // No CLI, no network or no vertical here.
  }
  await update($, status, () => read_ ?? null)
  if (!read_ || read_.waiting) await checkWaitingPromote($, launch)
}

/**
 * The open pull requests or studio chat branches, with checks and previews. Quiet when the CLI
 * has no answer, and a failed refresh clears what an earlier one showed: passing checks read
 * before the failure are not passing checks now.
 */
async function checkChanges($: Engine, launch: Launch) {
  const generation = ++changesGeneration
  let open: OpenChanges | undefined
  try {
    const r = await $.process.run([...launch.launcher, 'changes', '--json', ...targetArgs(launch.target)], { cwd: launch.cwd, timeoutMs: RUN_MS })
    open = r.exitCode === 0 ? changesIn(r.stdout) : undefined
  } catch {
    // No CLI, no network or no vertical here: nothing is shown.
  }
  // Refreshes can overlap: only the latest one started is shown, so a late answer never replaces
  // a newer failure.
  if (generation !== changesGeneration) return
  await update($, changes, () => open ?? null)
  if (open?.provider === 'github' && open.repository && (await read($, mergeMethod)) === null) {
    await checkMergeMethod($, launch.cwd, open.repository)
  }
}

/** How this GitHub repository lets a pull request merge, asked of the person's own `gh` once. */
async function checkMergeMethod($: Engine, cwd: string, repository: string) {
  try {
    const r = await $.process.run(
      ['gh', 'repo', 'view', repository, '--json', 'squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed'],
      { cwd, timeoutMs: GIT_MS },
    )
    const method = r.exitCode === 0 ? mergeMethodIn(r.stdout) : undefined
    if (method) await update($, mergeMethod, () => method)
  } catch {
    // No `gh`, or not signed in: the pane links to the pull request instead of merging it.
  }
}

/** The repository's branches against its base, newest first. Null outside a git repository. */
async function checkBranches($: Engine, cwd: string) {
  try {
    const head = await $.process.run(['git', 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd, timeoutMs: GIT_MS })
    const base = (head.exitCode === 0 ? baseIn(head.stdout) : undefined) ?? 'main'
    const list = (format: string) =>
      $.process.run(['git', 'for-each-ref', `--format=${format}`, 'refs/remotes/origin', 'refs/heads'], { cwd, timeoutMs: GIT_MS })
    let r = await list(refFormat(base))
    // `%(ahead-behind:…)` needs git 2.41; an older git refuses the format, so ask without counts.
    if (r.exitCode !== 0) r = await list(refFormat())
    await update($, branches, () => (r.exitCode === 0 ? branchesIn(r.stdout, base) : null))
  } catch {
    await update($, branches, () => null)
  }
}

/** Which of the quick-link files this vertical has. */
async function checkFiles($: Engine, cwd: string) {
  const dir = cwd.replace(/\/$/, '')
  const present: string[] = []
  for (const f of QUICK_FILES) {
    try {
      const s = await $.fs.stat(`${dir}/${f.path}`)
      if (s.kind === 'file') present.push(f.path)
    } catch {
      // Not in this project.
    }
  }
  await update($, files, () => present)
}

/**
 * Whether a promote waits for the person, whoever pushed it: a vertical deployed by its CI on
 * merge is refused there, in a log this session never ran, and the pane would otherwise be empty
 * while the dashboard asks. Shows what it finds unless the pane is already showing a promote.
 * Quiet when the directory is no vertical or nothing waits.
 */
async function checkWaitingPromote($: Engine, launch: Launch) {
  if ((await read($, promote)) !== null) return
  const waiting = await readReview($, launch, ['promote', '--review-only', '--json'])
  if (waiting) await update($, promote, cur => cur ?? { ...waiting, launch, status: IDLE })
}

/** The review one `promote --review-only` run answers, or undefined when it does not answer one. */
async function readReview($: Engine, launch: Launch, args: string[]) {
  try {
    const r = await $.process.run([...launch.launcher, ...args, ...targetArgs(launch.target)], { cwd: launch.cwd, timeoutMs: RUN_MS })
    return r.exitCode === 0 ? waitingPromoteIn(r.stdout, launch.target ?? NO_TARGET) : undefined
  } catch {
    // No CLI, no network or no vertical here: nothing is shown.
    return undefined
  }
}

/** Whether the session's directory is a vertical: its package.json names `substrat.slug`. */
async function inVertical($: Engine) {
  try {
    const cwd = await $.session.cwd()
    return slugIn(await $.fs.read(`${cwd.replace(/\/$/, '')}/package.json`)) !== undefined
  } catch {
    return false
  }
}

/**
 * The session-start check (#3194): only in a vertical — anywhere else no CLI is started. Quiet
 * whatever happens.
 */
async function checkAtStart($: Engine) {
  if (!(await inVertical($))) return
  try {
    await checkWaitingPromote($, await paneLaunch($))
  } catch {
    // Quiet.
  }
}

async function acknowledge($: Engine) {
  const p = await read($, promote)
  if (!p || p.target.kind !== 'known') return
  await update($, promote, cur => (cur === null ? null : { ...cur, status: RUNNING }))
  const args = promoteArgs(p)
  try {
    const r = await $.process.run([...p.launch.launcher, ...args], { cwd: p.launch.cwd, timeoutMs: RUN_MS })
    if (r.exitCode === 0) {
      await update($, promote, () => null)
      $.ui.toast(`${p.slug} promoted`)
      void $.prompt.submit({
        text: `${p.acks.length === 0 ? 'I promoted' : `I acknowledged ${p.acks.join(', ')} and promoted`} ${p.slug} ${p.versionId} in the Substrat pane.\n\n${tail(outputOf(r))}`,
      })
      void refresh($)
      return
    }
    // Prod moved since the diffs were read: the refusal prints the new review. Show that one.
    const again = promoteRefusalIn({ launcher: p.launch.launcher, args, sole: true }, outputOf(r))
    // The refusal reads the line this run made, so it names the control plane that line named.
    await update($, promote, cur =>
      cur === null
        ? null
        : again
          ? { ...again, target: p.target, launch: cur.launch, status: failed('What prod serves changed since this was shown. This is the review as it stands now.') }
          : { ...cur, status: failed(outputOf(r)) },
    )
  } catch (err) {
    await update($, promote, cur => (cur === null ? null : { ...cur, status: failed(String(err)) }))
  }
}

/**
 * Uploads the project's committed branch for a code review, against the merge-base with
 * origin/main as `substrat review upload --base` computes it, and tells the agent the id.
 */
async function startReview($: Engine) {
  if ((await read($, review))?.status.kind === 'running') return
  const launch = await paneLaunch($)
  if (launch.target?.kind !== 'known') {
    await update($, review, () => ({
      id: null,
      state: null,
      status: failed(`The pane does not know which control plane to upload to (${targetText(launch.target ?? NO_TARGET)}). Run \`substrat review upload --base origin/main --cp <control plane>\` by hand.`),
    }))
    return
  }
  await update($, review, () => ({ id: null, state: null, status: RUNNING }))
  try {
    const r = await $.process.run([...launch.launcher, 'review', 'upload', '--base', 'origin/main', '--json', ...targetArgs(launch.target)], {
      cwd: launch.cwd,
      timeoutMs: RUN_MS,
    })
    const stored = r.exitCode === 0 ? reviewUploadIn(r.stdout) : undefined
    if (!stored) {
      await update($, review, () => ({ id: null, state: null, status: failed(outputOf(r) || `substrat review upload exited ${r.exitCode}`) }))
      return
    }
    await update($, review, () => ({ ...stored, status: IDLE }))
    void $.prompt.submit({
      text: `I started a Substrat code review of this branch in the Substrat pane: review ${stored.id} is ${stored.state}. Read it with \`substrat review ${stored.id} --wait\`.`,
    })
  } catch (err) {
    await update($, review, () => ({ id: null, state: null, status: failed(String(err)) }))
  }
}

/**
 * Runs the write the person armed and then confirmed: a pull request merged or closed with
 * their own `gh`, or a branch deleted from `origin` with their own git. Nothing here retries or
 * forces: a branch protection, a failing required check or a missing permission answers as
 * GitHub answers, in the pane.
 */
async function runAction($: Engine) {
  const a = await read($, action)
  if (!a || a.status.kind !== 'confirm') return
  const cwd = await $.session.cwd()
  const c = await read($, changes)
  const method = await read($, mergeMethod)
  const n = prNumber(a.target)
  let argv: string[] | undefined
  if (a.kind === 'delete') {
    const b = await read($, branches)
    if (b && deletableBranch(a.target, b.base)) argv = ['git', 'push', 'origin', '--delete', a.target]
  } else if (n && c?.provider === 'github' && c.repository) {
    argv =
      a.kind === 'merge'
        ? method
          ? ['gh', 'pr', 'merge', n, '--repo', c.repository, `--${method}`]
          : undefined
        : ['gh', 'pr', 'close', n, '--repo', c.repository]
  }
  if (!argv) {
    await update($, action, cur => (cur === null ? null : { ...cur, status: failed('The pane cannot do that here.') }))
    return
  }
  await update($, action, cur => (cur === null ? null : { ...cur, status: RUNNING }))
  try {
    const r = await $.process.run(argv, { cwd, timeoutMs: GIT_MS })
    if (r.exitCode !== 0) {
      await update($, action, cur => (cur === null ? null : { ...cur, status: failed(outputOf(r) || `${argv![0]} exited ${r.exitCode}`) }))
      return
    }
    await update($, action, () => null)
    $.ui.toast(a.kind === 'merge' ? `${a.target} merged` : a.kind === 'close' ? `${a.target} closed` : `Branch ${a.target} deleted`)
    void refresh($, { fetch: true })
  } catch (err) {
    await update($, action, cur => (cur === null ? null : { ...cur, status: failed(String(err)) }))
  }
}

const arm = ($: Engine, kind: ChangeAction['kind'], target: string) =>
  void update($, action, () => ({ kind, target, status: { kind: 'confirm' } as const }))

/** Hands Claude a task in the person's words, as if they had typed it. */
const ask = ($: Engine, text: string) => void $.prompt.submit({ text })

/** Shows one of the project's files in a tab of its own, beside the pane. */
async function openDoc($: Engine, path: string, label: string) {
  const cwd = (await $.session.cwd()).replace(/\/$/, '')
  const full = `${cwd}/${path}`
  await update($, doc, () => ({ path: full, label, markdown: null, status: RUNNING }))
  void $.ui.open({ id: DOC_PANE, title: `${TITLE} · ${label}` })
  try {
    const text = await $.fs.read(full)
    const cut = text.length > DOC_CHARS ? `${text.slice(0, DOC_CHARS)}\n\n…` : text
    await update($, doc, cur => (cur === null || cur.path !== full ? cur : { ...cur, markdown: docMarkdown(path, cut), status: IDLE }))
  } catch (err) {
    await update($, doc, cur => (cur === null || cur.path !== full ? cur : { ...cur, status: failed(String(err)) }))
  }
}

/** Renders the entity model as a page (`substrat model view`) and shows where it is. */
async function openModelView($: Engine) {
  const cwd = await $.session.cwd()
  await update($, doc, () => ({ path: '', label: 'Model diagram', markdown: null, status: RUNNING }))
  void $.ui.open({ id: DOC_PANE, title: `${TITLE} · Model diagram` })
  try {
    const r = await $.process.run([...lastLauncher, 'model', 'view'], { cwd, timeoutMs: RUN_MS })
    const page = r.exitCode === 0 ? modelViewIn(r.stdout) : undefined
    await update($, doc, () =>
      page
        ? { path: page, label: 'Model diagram', markdown: 'The model diagram is a page of its own. Open it in your browser.', status: IDLE }
        : { path: '', label: 'Model diagram', markdown: null, status: failed(outputOf(r) || `substrat model view exited ${r.exitCode}`) },
    )
  } catch (err) {
    await update($, doc, () => ({ path: '', label: 'Model diagram', markdown: null, status: failed(String(err)) }))
  }
}

export const register: Register = (on, options) => {
  // `/config` → Approvals pane: off leaves the plugin as it was before the mod, skills and all.
  if (options.approvals === false) return

  on('session.start', async ($, e, next) => {
    ownsSubstrat = false
    try {
      await $.command.register({ name: PANE, description: 'Open the Substrat pane: approvals, changes, deploys and project links' })
      ownsSubstrat = true
    } catch {
      // A `substrat` skill owns the name. The command.run hook below still opens the pane on a
      // bare `/substrat` inside a vertical, and hands every other `/substrat` to the skill.
    }
    // Listed, not hidden: `isHidden` is newer than the Claude Code this plugin supports (CI pins one).
    await $.command.register({ name: LEGACY, description: 'Open the Substrat pane (the old name of /substrat)' })
    // #3194: a promote refused in CI waits in prod with nobody told. Ask once at the start, in the
    // background, so the line above the prompt says so before anyone opens the pane. Not awaited:
    // the CLI can take a while, and the session does not wait on it.
    $.clock.after(0, () => void checkAtStart($))

    return next(e)
  })

  // A bare `/substrat` in a vertical opens the pane. `/substrat <anything>`, or `/substrat`
  // anywhere else, is the design skill's, as it was before the pane took the name.
  on('command.run', { command: PANE }, async ($, e, next) => {
    // `args` is absent, not "", when a plugin runs the command with none.
    if (!ownsSubstrat && ((e.args ?? '').trim() !== '' || !(await inVertical($)))) return next(e)
    await openPane($)

    return { text: 'Substrat pane opened.' }
  }).catch(($, e, next) => next(e)) // the skill's `/substrat` must never break on the pane's account

  on('command.run', { command: LEGACY }, async $ => {
    await openPane($, 'overview')

    return { text: 'Substrat pane opened.' }
  }).catch(() => ({ text: 'The Substrat pane could not open.' }))

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) {
      ticker?.cancel()
      ticker = null
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const calls = substratCalls(e.command)
    const moves = movesRemote(e.command)
    if (calls.length === 0 && !moves) return next(e)
    if (calls.length > 0) lastLauncher = calls[calls.length - 1]!.launcher

    const sessionCwd = await $.session.cwd()
    // A design gate is shown even when the call is refused: it is the delta the agent wanted
    // approved, and the pane is where that happens now. After the agent's own run otherwise,
    // so the pane's run of `substrat plan` does not hold up the agent's.
    const showPlans = async () => {
      for (const call of calls) {
        const args = planArgs(call.args)
        if (args) await showPlan($, { launcher: call.launcher, cwd: cwdFor(sessionCwd, call.cd) }, args)
      }
    }

    const deny = refusalFor(e.command)
    if (deny) {
      await showPlans()
      return { deny }
    }

    const ran = await next(e)
    if (ran.deny !== undefined) return ran
    await showPlans()
    for (const call of calls) {
      // Where the call acted, when the command is that one call and says so (`targetOf`).
      const target = targetOf(call, ran.text ?? '')
      const launch: Launch = { launcher: call.launcher, cwd: cwdFor(sessionCwd, call.cd), target }
      // A call that named nothing, or a login that changed which plane is current, ends what was remembered.
      lastTarget = target.kind === 'known' && call.args[0] !== 'login' && call.args[0] !== 'logout' ? { target, cwd: launch.cwd } : undefined
      const renamed = renameReviewArgs(call, ran.text ?? '')
      const refusal = renamed ? (target.kind === 'known' ? await readReview($, launch, renamed) : undefined) : promoteRefusalIn(call, ran.text ?? '')
      if (!refusal) continue
      await update($, promote, () => ({ ...refusal, launch, status: IDLE }))
      await update($, tab, () => 'overview' as const)
      void $.ui.open({ id: PANE, title: TITLE })
    }
    // A push, a pull request or a deploy moved what the open pane lists: read it again.
    if (moves && ticker) void refresh($)

    return ran
  }).catch(($, e, next) => (next.called ? next(e) : refusalFor(e.command) ? { deny: refusalFor(e.command)! } : next(e)))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Markdown, Link } = $.ui.resolve(e)
    const p = await read($, plan)
    const q = await read($, promote)
    const r = await read($, review)
    const c = await read($, changes)
    const s = await read($, status)
    const b = await read($, branches)
    const a = await read($, action)
    const method = await read($, mergeMethod)
    const present = await read($, files)
    const at = await read($, refreshedAt)
    const current = await read($, tab)
    const l = await read($, live)
    const app = l?.apps.find(x => x.id === l.appId) ?? null
    const failing = c?.changes.filter(ch => ch.checks.state === 'failure') ?? []
    const waitingCount = (q !== null ? 1 : 0) + (p?.digest ? 1 : 0)

    const tabBar = (
      <Box gap={1} flexWrap="wrap">
        {TABS.map(t => {
          const badge = t.id === 'overview' && waitingCount > 0 ? ` (${waitingCount})` : t.id === 'changes' && c ? ` (${c.changes.length})` : ''
          return (
            <Button
              key={`tab-${t.id}`}
              label={`${t.label}${badge}`}
              variant={current === t.id ? 'primary' : 'secondary'}
              onPress={() => void showTab($, t.id)}
            />
          )
        })}
        <Button key="refresh" label="Refresh" onPress={() => void refresh($, { fetch: true })} />
      </Box>
    )
    const plane = reading === undefined ? '' : ` · from ${reading.kind === 'known' ? targetText(reading) : 'a control plane the pane could not name'}`
    const footer = <Text dimColor>{at ? `Read ${at.slice(11, 16)} UTC${plane} · refreshes every minute while open` : 'Not read yet: press Refresh.'}</Text>

    // ── Approvals: the design gate and the promote, wherever they are shown. ──
    const promoteBlock = q !== null && (
      <Box flexDirection="column" gap={1}>
        <Text bold>
          Promote {q.slug} {q.versionId}
        </Text>
        {q.mayMissChanges && (
          <Text>
            This project's CLI cannot see every change this promote makes: a Durable Object class it adds, which cannot be taken back once
            served, is not listed below. Update @substrat-run/cli to read the whole review.
          </Text>
        )}
        <Text>
          Runs against: {q.target.kind === 'known' ? targetText(q.target) : 'not known'}
        </Text>
        {q.acks.length === 0 ? (
          !q.mayMissChanges && <Text>Nothing in this promote needs acknowledging. Promoting runs it as shown below.</Text>
        ) : (
          <Text>
            Production refuses this promote until you have read what changes. Acknowledging runs {q.acks.join(' ')}
            {q.review ? ' for exactly the review below.' : '.'}
          </Text>
        )}
        <Markdown text={'```text\n' + q.text + '\n```'} />
        {q.status.kind === 'failed' && <Text color="error">{q.status.message}</Text>}
        {q.status.kind === 'running' ? (
          <Text dimColor>Promoting…</Text>
        ) : q.target.kind !== 'known' ? (
          <Box flexDirection="column" gap={1}>
            <Text color="error">
              The pane cannot tell which control plane this promote was asked of ({q.target.why}), so it offers no button. Run it yourself, with
              the control plane named: {promoteWords(q).join(' ')} --cp &lt;control plane&gt;
            </Text>
            <Button key="promote-dismiss" label="Not now" onPress={() => void update($, promote, () => null)} />
          </Box>
        ) : (
          <Box gap={1}>
            <Button
              key="promote-ack"
              variant="primary"
              label={q.acks.length === 0 ? 'Promote' : 'Acknowledge and promote'}
              onPress={() => void acknowledge($)}
            />
            <Button key="promote-dismiss" label="Not now" onPress={() => void update($, promote, () => null)} />
          </Box>
        )}
      </Box>
    )
    const planBlock = p !== null && (
      <Box flexDirection="column" gap={1}>
        <Text bold>Design gate</Text>
        {p.markdown === null && p.status.kind !== 'failed' && <Text dimColor>Running substrat plan…</Text>}
        {p.markdown !== null && <Markdown text={p.markdown} />}
        {p.status.kind === 'failed' && <Text color="error">{p.status.message}</Text>}
        {p.markdown !== null && p.digest === null && <Text dimColor>Nothing to approve: the model is unchanged.</Text>}
        {p.digest !== null && p.status.kind !== 'running' && (
          <Box flexDirection="column" gap={1}>
            <Input
              key="plan-by"
              label="Approved by"
              value={p.by}
              onInput={v => void update($, plan, cur => (cur === null ? null : { ...cur, by: v }))}
              onSubmit={v => void update($, plan, cur => (cur === null ? null : { ...cur, by: v }))}
            />
            <Input
              key="plan-why"
              label="Why"
              placeholder="The reason, in your words"
              value={p.why}
              onInput={v => void update($, plan, cur => (cur === null ? null : { ...cur, why: v }))}
              onSubmit={v => void update($, plan, cur => (cur === null ? null : { ...cur, why: v }))}
            />
            <Box gap={1}>
              <Button
                key="plan-approve"
                variant="primary"
                label={p.by.trim() && p.why.trim() ? 'Approve' : 'Approve (fill in who and why)'}
                onPress={() => void approvePlan($)}
              />
              <Button key="plan-refresh" label="Refresh" onPress={() => void renderPlan($)} />
              <Button key="plan-dismiss" label="Not now" onPress={() => void update($, plan, () => null)} />
            </Box>
          </Box>
        )}
        {p.status.kind === 'running' && <Text dimColor>Approving…</Text>}
      </Box>
    )

    // The code review row: the button, and the review it started.
    const codeReview = (
      <Box flexDirection="column">
        {r?.id && (
          <Text>
            Review {r.id}: {r.state}
          </Text>
        )}
        {r?.status.kind === 'failed' && <Text color="error">{r.status.message}</Text>}
        {r?.status.kind === 'running' ? (
          <Text dimColor>Uploading the branch for review…</Text>
        ) : (
          <Box gap={1}>
            <Button key="start-review" label="Start a code review" onPress={() => void startReview($)} />
          </Box>
        )}
      </Box>
    )

    const prodLine = s?.prod ? (
      <Text>
        Prod serves {s.prod.version ?? short(s.prod.versionId)}
        {s.prod.servingVersionId && s.prod.servingVersionId !== s.prod.versionId ? (
          <Text color="error"> (scopes still run {short(s.prod.servingVersionId)})</Text>
        ) : null}
      </Text>
    ) : s ? (
      <Text dimColor>Nothing is in prod yet.</Text>
    ) : null

    // ── The live app, as the dashboard reads it ──
    const appPicker = l !== null && l.apps.length > 1 && (
      <Box gap={1} flexWrap="wrap">
        <Text dimColor>App:</Text>
        {l.apps.map(x => (
          <Button
            key={`app-${x.id}`}
            label={x.name}
            variant={x.id === l.appId ? 'primary' : 'secondary'}
            onPress={() => void chooseApp($, x.id)}
          />
        ))}
      </Box>
    )
    const t = l?.traffic
    const trafficLine = t ? (
      t.available ? (
        <Text>
          {t.requests} requests, <Text color={t.errors > 0 ? 'error' : undefined}>{t.errors} errors</Text>
          {t.requests > 0 ? ` (${((100 * t.errors) / t.requests).toFixed(1)}%)` : ''} in the last {t.hours} h
          {t.peakP95Ms !== null ? ` · slowest p95 ${Math.round(t.peakP95Ms)} ms` : ''}
        </Text>
      ) : (
        <Text dimColor>The platform keeps no traffic for this app.</Text>
      )
    ) : (
      <Text dimColor>Reading traffic…</Text>
    )
    const liveBlock = l !== null && (
      <Box flexDirection="column">
        <Text bold>Live{app ? ` · ${app.name}` : ''}</Text>
        {appPicker}
        {l.problem !== null ? <Text dimColor>{l.problem}</Text> : trafficLine}
        {app?.hostname && <Link href={`https://${app.hostname}`} label={app.hostname} />}
      </Box>
    )
    const liveHeader = (what: string) =>
      l === null ? (
        <Text dimColor>Reading the live app…</Text>
      ) : (
        <Box flexDirection="column">
          <Text bold>
            {what}
            {app ? ` · ${app.name}` : ''}
          </Text>
          {appPicker}
          {l.problem !== null && <Text dimColor>{l.problem}</Text>}
        </Box>
      )
    const changeInDashboard = (what: string) => (
      <Box gap={1} flexWrap="wrap">
        <Text dimColor>{what}</Text>
        <Link href={DASHBOARD} label="Open the dashboard" />
      </Box>
    )

    // ── People ──
    if (current === 'people') {
      const people = l?.people
      return (
        <Box flexDirection="column" gap={1}>
          {tabBar}
          {liveHeader('People')}
          {people && (
            <Box flexDirection="column">
              <Text bold>Members ({people.members.length})</Text>
              {people.members.length === 0 && <Text dimColor>Nobody is a member yet.</Text>}
              {people.members.map((m, i) => (
                <Box key={`member-${i}`} gap={1} flexWrap="wrap">
                  <Text>{m.who}</Text>
                  <Text dimColor>{m.roles.join(', ') || 'no role'}</Text>
                  {m.owner && <Text color="success">owner</Text>}
                  {m.logins === 0 && <Text color="warning">never signed in</Text>}
                </Box>
              ))}
            </Box>
          )}
          {people && people.invites.length > 0 && (
            <Box flexDirection="column">
              <Text bold>Open invites ({people.invites.length})</Text>
              {people.invites.map((i, n) => (
                <Box key={`invite-${n}`} gap={1}>
                  <Text>{i.who}</Text>
                  <Text dimColor>{i.roles.join(', ')}</Text>
                </Box>
              ))}
            </Box>
          )}
          {l?.problem === null && !people && <Text dimColor>Reading the members…</Text>}
          {changeInDashboard('Invite someone, change a role or remove a member in the dashboard.')}
          {footer}
        </Box>
      )
    }

    // ── Settings ──
    if (current === 'settings') {
      const set = l?.settings
      return (
        <Box flexDirection="column" gap={1}>
          {tabBar}
          {liveHeader('Settings')}
          {set && (
            <Box flexDirection="column">
              <Text bold>Environment</Text>
              {set.env.length === 0 && <Text dimColor>This vertical declares no settings.</Text>}
              {set.env.map(v => (
                <Box key={`env-${v.key}`} gap={1} flexWrap="wrap">
                  <Text>{v.key}</Text>
                  {v.label !== v.key && <Text dimColor>{v.label}</Text>}
                  {v.set ? (
                    <Text color="success">{v.secret ? 'secret, set' : (v.value ?? 'set')}</Text>
                  ) : (
                    <Text color={v.required ? 'error' : 'warning'}>{v.required ? 'required, not set' : 'not set'}</Text>
                  )}
                </Box>
              ))}
            </Box>
          )}
          {set && (
            <Box flexDirection="column">
              <Text bold>Hostnames</Text>
              {set.defaultHostname && <Link href={`https://${set.defaultHostname}`} label={`${set.defaultHostname} (default)`} />}
              {set.hostnames.map(host => (
                <Box key={`host-${host.hostname}`} gap={1}>
                  <Link href={`https://${host.hostname}`} label={host.hostname} />
                  <Text dimColor>{host.status}</Text>
                  {host.canonical && <Text color="success">canonical</Text>}
                </Box>
              ))}
              {set.hostnames.length === 0 && !set.defaultHostname && <Text dimColor>No hostname is bound.</Text>}
            </Box>
          )}
          {l?.problem === null && !set && <Text dimColor>Reading the settings…</Text>}
          {changeInDashboard('Change a setting or bind a hostname in the dashboard.')}
          {footer}
        </Box>
      )
    }

    // ── Overview ──
    if (current === 'overview') {
      return (
        <Box flexDirection="column" gap={1}>
          {tabBar}
          {promoteBlock}
          {planBlock}
          {q === null && p === null && (
            <Box flexDirection="column">
              <Text dimColor>Nothing is waiting for your approval.</Text>
              <Text dimColor>A design gate or a promote that needs you shows here.</Text>
            </Box>
          )}
          {(s || failing.length > 0) && (
            <Box flexDirection="column">
              <Text bold>{s ? s.slug : 'This vertical'}</Text>
              {prodLine}
              {s?.waiting && q === null && (
                <Text>
                  {s.waiting.version} is admitted and waiting for a promote{s.waiting.needs.length > 0 ? ` (needs ${s.waiting.needs.join(' ')})` : ''}.
                </Text>
              )}
              {failing.length > 0 && (
                <Box gap={1}>
                  <Text color="error">
                    Checks fail on {failing.length} {failing.length === 1 ? 'change' : 'changes'}.
                  </Text>
                  <Button key="see-changes" label="See changes" onPress={() => void update($, tab, () => 'changes' as const)} />
                </Box>
              )}
            </Box>
          )}
          {liveBlock}
          {s && s.failures.length > 0 && (
            <Box flexDirection="column">
              <Text bold>Recent failures in prod</Text>
              {s.failures.map((f, i) => (
                <Box key={`failure-${i}`} gap={1}>
                  <Text color="error">
                    {f.at.slice(0, 16).replace('T', ' ')} {f.operation ?? f.stage ?? ''}
                    {f.status !== null ? ` ${f.status}` : ''}
                    {f.message ? `: ${f.message.slice(0, 120)}` : ''}
                  </Text>
                  <Button key={`ask-failure-${i}`} label="Ask Claude" onPress={() => ask($, failurePrompt(s.slug, f))} />
                </Box>
              ))}
            </Box>
          )}
          <Box flexDirection="column">
            <Text bold>Project</Text>
            <Box gap={1} flexWrap="wrap">
              {QUICK_FILES.filter(f => present === null || present.includes(f.path)).map(f => (
                <Button key={`file-${f.path}`} label={f.label} onPress={() => void openDoc($, f.path, f.label)} />
              ))}
              {(present === null || present.includes('spec/model.ts')) && (
                <Button key="model-view" label="Model diagram" onPress={() => void openModelView($)} />
              )}
            </Box>
            <Box gap={2} flexWrap="wrap">
              <Link href={DASHBOARD} label="Dashboard" />
              {c?.provider === 'github' && c.repository && <Link href={`https://github.com/${c.repository}`} label="Repository" />}
              {s?.previews
                .filter(pr => pr.url)
                .slice(0, 3)
                .map(pr => <Link key={`link-${pr.tag}`} href={pr.url!} label={`Preview ${pr.tag}`} />)}
            </Box>
          </Box>
          {footer}
        </Box>
      )
    }

    // ── Changes ──
    if (current === 'changes') {
      const confirmRow = (kind: ChangeAction['kind'], target: string, what: string) =>
        a && a.kind === kind && a.target === target ? (
          <Box flexDirection="column">
            {a.status.kind === 'confirm' && (
              <Box gap={1}>
                <Button key={`confirm-${kind}-${target}`} variant="primary" label={what} onPress={() => void runAction($)} />
                <Button key={`cancel-${kind}-${target}`} label="Cancel" onPress={() => void update($, action, () => null)} />
              </Box>
            )}
            {a.status.kind === 'running' && <Text dimColor>Working…</Text>}
            {a.status.kind === 'failed' && (
              <Box flexDirection="column">
                <Text color="error">{a.status.message}</Text>
                <Button key={`dismiss-${kind}-${target}`} label="OK" onPress={() => void update($, action, () => null)} />
              </Box>
            )}
          </Box>
        ) : null
      const base = b?.base ?? 'main'
      const prBranches = new Set(c?.changes.map(ch => ch.branch) ?? [])
      const canMerge = c?.provider === 'github' && c.repository !== null

      return (
        <Box flexDirection="column" gap={1}>
          {tabBar}
          {c === null ? (
            <Text dimColor>The open changes could not be read. Is the CLI signed in (substrat login)?</Text>
          ) : (
            <Box flexDirection="column">
              <Text bold>Open {c.provider === 'artifacts' ? 'studio chats' : 'pull requests'}{c.repository ? ` in ${c.repository}` : ''}</Text>
              {(c.reason !== null || c.provider === null) && <Text dimColor>{c.reason ?? 'No repository can be read.'}</Text>}
              {c.provider !== null && c.changes.length === 0 && <Text dimColor>No open changes.</Text>}
              {c.changes.map(ch => {
                const n = prNumber(ch.id)
                return (
                  <Box key={ch.id} flexDirection="column">
                    <Text>
                      {ch.id} {ch.title} <Text dimColor>({ch.branch})</Text>
                    </Text>
                    {ch.checks.state === 'failure' ? <Text color="error">{changeLine(ch)}</Text> : <Text dimColor>{changeLine(ch)}</Text>}
                    <Box gap={1} flexWrap="wrap">
                      {ch.url && <Link href={ch.url} label="Open" />}
                      {ch.preview?.url && <Link href={ch.preview.url} label="Preview" />}
                      {n && canMerge && method && (
                        <Button key={`merge-${ch.id}`} label={MERGE_LABEL[method]} onPress={() => arm($, 'merge', ch.id)} />
                      )}
                      {n && canMerge && <Button key={`close-${ch.id}`} label="Close" onPress={() => arm($, 'close', ch.id)} />}
                      {ch.checks.state === 'failure' && (
                        <Button
                          key={`fix-${ch.id}`}
                          label="Ask Claude to fix"
                          onPress={() => ask($, fixChecksPrompt({ id: ch.id, title: ch.title, branch: ch.branch, failing: ch.checks.failing }))}
                        />
                      )}
                    </Box>
                    {confirmRow(
                      'merge',
                      ch.id,
                      `${method ? MERGE_LABEL[method] : 'Merge'} ${ch.id} into ${base}${ch.checks.state === 'success' ? '' : ` (${CHECKS[ch.checks.state]})`}`,
                    )}
                    {confirmRow('close', ch.id, `Close ${ch.id} without merging`)}
                  </Box>
                )
              })}
              {c.provider === 'github' && !method && c.changes.length > 0 && (
                <Text dimColor>To merge from here, install the GitHub CLI and sign in (gh auth login).</Text>
              )}
              {c.provider === 'artifacts' && c.changes.length > 0 && <Text dimColor>Merge a studio chat in the studio.</Text>}
            </Box>
          )}
          {b && (
            <Box flexDirection="column">
              <Text bold>Branches against {base}</Text>
              {b.branches.length === 0 && <Text dimColor>No branches but {base}.</Text>}
              {b.branches.map((br: Branch) => {
                const hasPr = prBranches.has(br.name)
                return (
                  <Box key={`branch-${br.name}`} flexDirection="column">
                    <Box gap={1} flexWrap="wrap">
                      <Text>{br.name}</Text>
                      {br.ahead !== null && (
                        <Text dimColor>
                          ↑{br.ahead} ↓{br.behind}
                        </Text>
                      )}
                      {hasPr && <Text color="success">pull request</Text>}
                      {!br.remote && <Text color="warning">not pushed</Text>}
                      <Text dimColor>
                        {day(br.date)} {br.author}
                      </Text>
                    </Box>
                    <Text dimColor>{br.subject}</Text>
                    <Box gap={1}>
                      {!hasPr && br.ahead !== 0 && (
                        <Button key={`pr-${br.name}`} label={br.remote ? 'Ask Claude to open a PR' : 'Ask Claude to push it'} onPress={() => ask($, openPrPrompt(br, base))} />
                      )}
                      {br.remote && !hasPr && deletableBranch(br.name, base) && (
                        <Button key={`delete-${br.name}`} label="Delete" onPress={() => arm($, 'delete', br.name)} />
                      )}
                    </Box>
                    {confirmRow('delete', br.name, `Delete ${br.name} from origin${br.ahead ? ` (${br.ahead} commits not in ${base})` : ''}`)}
                  </Box>
                )
              })}
              {b.more > 0 && <Text dimColor>and {b.more} older branches</Text>}
            </Box>
          )}
          {codeReview}
          {footer}
        </Box>
      )
    }

    // ── Deploys ──
    return (
      <Box flexDirection="column" gap={1}>
        {tabBar}
        {promoteBlock}
        {s === null ? (
          <Text dimColor>The deploys could not be read. Is this a vertical, and is the CLI signed in (substrat login)?</Text>
        ) : (
          <Box flexDirection="column" gap={1}>
            {prodLine}
            {s.waiting && q === null && (
              <Box gap={1}>
                <Text>{s.waiting.version} waits for a promote.</Text>
                <Button key="check-waiting" label="Review it" onPress={() => void checkPlane($)} />
              </Box>
            )}
            <Box flexDirection="column">
              <Text bold>Versions</Text>
              {s.versions.length === 0 && <Text dimColor>None pushed yet.</Text>}
              {s.versions.map(v => (
                <Text key={`version-${v.id}`}>
                  {v.version || short(v.id)} <Text dimColor>{v.admission}</Text>
                  {s.prod?.versionId === v.id ? <Text color="success"> prod</Text> : null}
                </Text>
              ))}
            </Box>
            <Box flexDirection="column">
              <Text bold>Previews</Text>
              {s.previews.length === 0 && <Text dimColor>No live previews.</Text>}
              {s.previews.map(pr => (
                <Box key={`preview-${pr.tag}`} gap={1}>
                  {pr.url ? <Link href={pr.url} label={pr.tag} /> : <Text>{pr.tag}</Text>}
                  {pr.expiresAt && <Text dimColor>until {day(pr.expiresAt)}</Text>}
                </Box>
              ))}
            </Box>
            <Link href={DASHBOARD} label="Open the dashboard" />
          </Box>
        )}
        {footer}
      </Box>
    )
  })

  // A project file the person opened from the Overview's links.
  on('ui.render', { component: 'Pane', requestId: DOC_PANE }, async ($, e) => {
    const { Box, Text, Markdown, Link } = $.ui.resolve(e)
    const d = await read($, doc)
    if (d === null) return <Text dimColor>Nothing to show.</Text>
    return (
      <Box flexDirection="column" gap={1}>
        {d.path && <Link href={fileHref(d.path)} label={d.path} />}
        {d.status.kind === 'running' && <Text dimColor>Reading…</Text>}
        {d.status.kind === 'failed' && <Text color="error">{d.status.message}</Text>}
        {d.markdown !== null && <Markdown text={d.markdown} />}
      </Box>
    )
  })

  // While something waits and the pane may be closed, one line above the prompt says so.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const p = await read($, plan)
    const q = await read($, promote)
    const waiting = q !== null ? `promote of ${q.slug} waits for your acknowledgement` : p?.digest ? 'a design gate waits for your approval' : null
    if (waiting === null || e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)

    return (
      <Box gap={1}>
        <Text>Substrat: {waiting}</Text>
        <Button key="open-approvals" label="Open" onPress={() => void openPane($, 'overview')} />
      </Box>
    )
  })
}
