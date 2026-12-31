/** What the approvals pane (#3146) is showing, and where its answer stands. */
export type Status =
  | { readonly kind: 'idle' }
  | { readonly kind: 'running' }
  | { readonly kind: 'failed'; readonly message: string };

/** Where a command acts: the control plane, and the workspace when one was chosen. */
export type Target = { readonly cp: string; readonly tenant?: string };

/**
 * A target read for certain, or why it could not be. A line is run for a person on a `known` target only,
 * and the pane shows it before the person presses.
 */
export type TargetRead = { readonly kind: 'known'; readonly target: Target } | { readonly kind: 'unknown'; readonly why: string };

/** How the CLI is started for this vertical, as the agent started it, and where the pane's own runs of it act. */
export type Launch = { readonly launcher: readonly string[]; readonly cwd: string; readonly target?: TargetRead };

/** A design gate waiting for the person: the delta as `substrat plan` renders it. */
export type PlanApproval = {
  readonly launch: Launch;
  /** `['plan', dir?, '--base', ref?]`: the arguments that render this delta again. */
  readonly plan: readonly string[];
  /** The rendered delta; null until the pane has run it. */
  readonly markdown: string | null;
  /** The digest the delta names; null for an empty delta or one not rendered yet. */
  readonly digest: string | null;
  readonly by: string;
  readonly why: string;
  readonly status: Status;
};

/** A promote the control plane refused until a person acknowledges what it printed. */
export type PromoteApproval = {
  readonly launch: Launch;
  readonly slug: string;
  readonly versionId: string;
  readonly acks: readonly string[];
  readonly review: string | null;
  /** Where the control plane was asked; the acknowledgement runs there, and only when this is known. */
  readonly target: TargetRead;
  readonly text: string;
  /** Read by a CLI that cannot see every change the promote makes, a Durable Object class among them. */
  readonly mayMissChanges?: true;
  readonly status: Status;
};

/** A code review the person started from the pane: the id and state the upload answered. */
export type CodeReview = {
  readonly id: string | null;
  readonly state: string | null;
  readonly status: Status;
};

/** The vertical's open changes, as `substrat changes --json` answers them. */
export type OpenChanges = {
  readonly provider: 'github' | 'artifacts' | null;
  readonly repository: string | null;
  /** Why none can be read, when `provider` is null; or why some of what it shows is unknown. */
  readonly reason: string | null;
  readonly changes: readonly {
    readonly id: string;
    readonly title: string;
    readonly branch: string;
    readonly url: string | null;
    readonly checks: { readonly state: 'success' | 'failure' | 'pending' | 'none' | 'unknown'; readonly failing: readonly string[] };
    readonly preview: { readonly tag: string; readonly url: string | null } | null;
  }[];
};

/** The pane's tabs. */
export type Tab = 'overview' | 'changes' | 'deploys' | 'people' | 'settings';

/** The vertical at a glance, as `substrat status --json` answers it (the fields the pane shows). */
export type PaneStatus = {
  readonly slug: string;
  readonly prod: { readonly versionId: string; readonly version: string | null; readonly servingVersionId: string | null } | null;
  readonly versions: readonly { readonly id: string; readonly version: string; readonly admission: string }[];
  readonly waiting: { readonly versionId: string; readonly version: string; readonly needs: readonly string[] } | null;
  readonly previews: readonly { readonly tag: string; readonly url: string | null; readonly expiresAt: string | null }[];
  readonly failures: readonly {
    readonly at: string;
    readonly operation: string | null;
    readonly stage: string | null;
    readonly status: number | null;
    readonly message: string | null;
    readonly reference: string | null;
  }[];
};

/** One branch of the vertical's repository, as `git for-each-ref` lists it. */
export type Branch = {
  readonly name: string;
  readonly head: string;
  readonly date: string;
  readonly author: string;
  readonly subject: string;
  /** On `origin`; false for a local branch never pushed. */
  readonly remote: boolean;
  readonly local: boolean;
  /** Commits ahead of and behind the base; null where git could not count them. */
  readonly ahead: number | null;
  readonly behind: number | null;
};

/** The repository's branches against its base, newest first, at most a page of them. */
export type Branches = { readonly base: string; readonly branches: readonly Branch[]; readonly more: number };

/** How a pull request merges where the repository allows it. */
export type MergeMethod = 'squash' | 'merge' | 'rebase';

/** A write the person asked for in the Changes tab: armed, under way, or what it answered. */
export type ChangeAction = {
  readonly kind: 'merge' | 'close' | 'delete';
  /** A pull request's `#12`, or a branch name for `delete`. */
  readonly target: string;
  readonly status: { readonly kind: 'confirm' } | Status;
};

/** A project file the pane shows in its own tab. */
export type Doc = { readonly path: string; readonly label: string; readonly markdown: string | null; readonly status: Status };

/** One of the team's apps that runs this vertical, as `substrat dashboard apps` lists it. */
export type LiveApp = { readonly id: string; readonly name: string; readonly hostname: string | null };

/** An app's traffic over a window, summed from `substrat dashboard apps/<id>/traffic`. */
export type Traffic = {
  readonly hours: number;
  readonly requests: number;
  readonly errors: number;
  /** The slowest bucket's p95, in milliseconds; null when no bucket had one. */
  readonly peakP95Ms: number | null;
  /** False when the platform keeps no traffic for this app. */
  readonly available: boolean;
};

/** An app's members and open invites, from `substrat dashboard apps/<id>/members`. */
export type People = {
  readonly members: readonly { readonly who: string; readonly roles: readonly string[]; readonly owner: boolean; readonly logins: number }[];
  readonly invites: readonly { readonly who: string; readonly roles: readonly string[] }[];
};

/** An app's settings as the dashboard reads them: environment, hostnames. Secrets are never values. */
export type AppSettings = {
  readonly env: readonly {
    readonly key: string;
    readonly label: string;
    readonly secret: boolean;
    readonly required: boolean;
    readonly set: boolean;
    /** The stored value of a setting that is not secret; null for a secret or one never set. */
    readonly value: string | null;
  }[];
  readonly hostnames: readonly { readonly hostname: string; readonly status: string; readonly canonical: boolean }[];
  readonly defaultHostname: string | null;
};

/**
 * The live app behind this vertical, read from the dashboard with the CLI's login: which of the
 * team's apps runs it, and that app's traffic, people and settings. `problem` says why there is
 * nothing to show (not signed in, a CLI without `substrat dashboard`, no app installed).
 */
export type Live = {
  readonly apps: readonly LiveApp[];
  readonly appId: string | null;
  readonly traffic: Traffic | null;
  readonly people: People | null;
  readonly settings: AppSettings | null;
  readonly problem: string | null;
};

declare module 'claude-code' {
  interface PluginState {
    substrat: {
      plan: Shaped<PlanApproval | null>;
      promote: Shaped<PromoteApproval | null>;
      review: Shaped<CodeReview | null>;
      changes: Shaped<OpenChanges | null>;
      tab: Shaped<Tab>;
      status: Shaped<PaneStatus | null>;
      branches: Shaped<Branches | null>;
      mergeMethod: Shaped<MergeMethod | null>;
      action: Shaped<ChangeAction | null>;
      doc: Shaped<Doc | null>;
      refreshedAt: Shaped<string | null>;
      /** The quick-link files this vertical has, relative to its directory. */
      files: Shaped<readonly string[] | null>;
      live: Shaped<Live | null>;
    };
  }
}
