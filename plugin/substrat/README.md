# Substrat — Claude Code plugin

Guided vertical-building on [Substrat](https://substrat.net), for a project you did not
scaffold.

```sh
claude plugin marketplace add https://substrat.net/marketplace.json
claude plugin install substrat@substrat-run
```

In Claude Desktop: **+** → Plugins → Add plugin.

## What it carries

- **`/substrat`** — routes you into the build flow. If the directory is already a Substrat
  vertical it reads that project's `AGENTS.md` and `.substrat/playbook.md`; if it is empty
  it scaffolds one with `npm create substrat` first.
- **`/substrat-help`** — what the plugin can do, and which skill fits. The discovery
  surface for everything else here.
- **`/substrat-plan`** — the design gate of a change, as a concept delta: `substrat plan`
  renders the entities before and after, the lifecycle and permission changes, the
  spec-version impact and the decisions-log entry, then stops. Only the user's approval runs
  `substrat plan --approve`, which records it in `spec/concept.md`.
- **`/substrat-plugin-init`** — writes the knowledge import (`CLAUDE.md` → `AGENTS.md`)
  into a vertical the scaffold never reached, and records the kernel version the session
  hook reports against. Re-run it after upgrading the plugin.
- **`/substrat-deploy`** — `substrat login` → `substrat push --promote prod`, and the two
  acknowledgement checkpoints. Our ack flags make deploying a *safer* thing to guide than
  most deploy automation, because the human stop is already mechanical: the skill's job is
  to present the permission and migration diffs well, never to click through them.
- **`/substrat-pr-preview`** — the Substrat repository's PR → per-PR preview workflow.
  It describes published-package impact for the maintainers' release notes, shows permission
  and migration diffs for human review, surfaces the preview URL and reaps the preview when
  the PR closes.
- **`/substrat:review`** — checks a change against Substrat's own rules (scope isolation,
  permission checks, generated files, migration losses, personal data, lifecycles, secrets,
  tests) before you push. It checks Substrat's rules only; run the editor's own review
  (`/code-review`) first for general bugs. One checklist, [`review/checklist.md`](review/checklist.md), read by
  this skill and by any other runner (a platform-run review, say) alike.
- **A `SessionStart` hook** — silent in any project that is not a Substrat vertical. In one
  that is, it tells the agent where the rules live and which docs slice describes the kernel
  version actually installed, so it does not answer from a cached memory of a 0.x API.
- **The Substrat pane** (`/substrat`), a Claude Code mod: the dashboard's work for one
  vertical, condensed beside the chat, so you rarely have to leave Claude. Five tabs:
  - **Overview** — what waits for you (a design gate to approve, a promote to acknowledge),
    what prod serves and what failed there lately, each failure with an *Ask Claude* button,
    the live app's traffic over the last day (requests, errors, the slowest p95), and quick links: the concept, the model, its diagram, `PERMISSIONS.md`, `MIGRATIONS.md`,
    `openapi.json`, the playbook, the dashboard, the repository and the live previews.
  - **Changes** — the open pull requests (or studio chats) with their checks and previews, and
    every branch of the repository against its base, ahead and behind. *Squash and merge* (or
    whichever method the repository allows), *Close* and *Delete branch* run your own `gh` and
    `git`, each after a second press that says exactly what it will do. *Ask Claude to fix*
    hands it a pull request's failing checks; *Ask Claude to open a PR* a branch without one.
    *Start a code review* uploads the branch for the hosted review (`substrat review upload
    --base origin/main`) and tells Claude the review's id.
  - **Deploys** — what prod serves, the newest versions and how their admission went, the live
    previews.
  - **People** — the live app's members, their roles, who never signed in, and the open invites.
  - **Settings** — the live app's environment (a secret shows as set or not, never its value)
    and its hostnames.

  People and Settings read what the dashboard shows you, and change nothing: an invite, a role or
  a setting is changed in the dashboard, which each tab links to. Where your team installed the
  vertical more than once, the pane lets you pick which app it reads.

  The pane reads everything again every minute while it is open, and after Claude pushes,
  opens a pull request or deploys; People and Settings are read when you open them. It reads
  through the CLI (`substrat status`, `changes` and `promote --review-only`, each `--json`, and
  `substrat dashboard` for the live app, with your `substrat login`) and the repository itself;
  nothing in it holds a credential, and merging needs the GitHub CLI signed in (`gh auth login`).

  **`/substrat` and the design skill share a name.** A bare `/substrat` inside a vertical (a
  directory whose `package.json` declares `substrat.slug`) opens the pane; `/substrat` with
  anything after it, or anywhere else, is the `substrat` design skill as before. The pane's old
  command, `/substrat-approvals`, still opens it.

  **The approvals.** When Claude runs `substrat plan`, or a promote is refused until someone
  acknowledges what it changes, the pane opens with what the CLI printed: the concept delta, or
  the permission and migration diffs. You approve there, with your name and reason for a design
  gate, and the pane runs the exact CLI line: the digest you read, or the `--ack-*` flags the
  refusal named with its `--review` token. Claude is told the outcome and carries on. A Bash
  call of Claude's that passes `plan --approve` or an `--ack-*` flag itself is refused. A
  promote that waits in prod without having run in the session (one your CI deploy pushed on
  merge, say) shows there too: the session's start (in a vertical), `/substrat` and the pane's
  *Refresh* ask the control plane, and a line above the prompt says when one waits. A refusal
  printed in CI ends by pointing here. A builder may start a code review of a vertical its
  workspace owns once staff have granted the workspace the `review` entitlement, five reviews
  in progress at a time.

### The pane, in more detail

In Claude Desktop you rarely type a command: Claude runs the CLI for you, so without the pane
the approval flags would be typed by Claude. The skills tell it not to, and the pane makes
that the easy path: Claude has no way to press the pane's buttons, only you do. The same holds
for a merge, a close and a branch deletion: those are your buttons, run with your `gh` and
`git`, and GitHub's branch protection answers them as it would answer you.

It is a tripwire, not a security boundary. Claude could still run the CLI some other way,
which would be a visible act in the transcript. What holds regardless is the control plane's
review token, which refuses an acknowledgement of a diff that moved since it was printed, and
CI.

- **Needs** Claude Code with mods, which the desktop app's Code tab and a current terminal
  both have. Without mods it does nothing and the plugin works as before.
- **Turn it off** in `/config` → *Substrat pane*. The guard and the pane go together.
- **Without it** you approve as before: Claude prints the diff, you say yes in the chat, and
  the skills hold Claude to running the approval line only after that.
- **Not yet in it**: logs and request traces, and any change to people or settings. Those stay
  in the dashboard.
- **Tested** with `claude plugin validate --strict plugin/substrat` and
  `claude plugin test plugin/substrat`, which need no account. CI runs both on every change
  under `plugin/` and on every push to main.

There is deliberately no `start-dev-server` skill: Claude Desktop runs a project's dev
servers natively, from the topology the vertical already declares.

## What it deliberately does not carry

The build flow itself. That lives in the project, in `.substrat/playbook.md`, pinned to the
kernel installed there. A copy inside the plugin would be a copy that goes stale on its own
schedule, and the rules an agent must not violate are exactly the wrong thing to be stale
about. Every scaffolded project also carries its own copy of this skill and this hook, so
the plugin adds nothing there and stays out of the way.

Source of truth: [`plugin/substrat/`](https://github.com/substrat-run/substrat/tree/main/plugin/substrat)
in the Substrat monorepo. The hook script is emitted from the scaffold template's copy and
`pnpm lint:plugin --check` fails if they diverge.

Apache-2.0.
