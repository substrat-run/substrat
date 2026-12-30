/**
 * BuilderAgent — the studio's durable home, now with EXECUTION (#625 shell,
 * #626 workspace; builder-studio.md §7.1).
 *
 * State (registry, per-chat history, model choice) lives in DO storage under
 * keys mirroring the local `.builder/` files. Execution runs in the Sandbox
 * container (builder.Dockerfile — the monorepo, warm): the DO builds a
 * `ContainerWorkspace` over the sandbox stub and reuses the SAME turn loop the
 * local server runs — generator over a project-rooted
 * workspace, runTurn with standalone gates, commit-per-turn. The skills arrive
 * from the image (the container has `.claude/skills/`), read once and cached.
 *
 * Source lives in tenant-owned GitHub or Cloudflare Artifacts repositories (D-66).
 * The container is disposable; source is pushed after commits, to the current
 * chat's branch — the base moves only by a merge (chats.ts). Project and session
 * metadata, plus disposable editor snapshots, live in this tenant's agent DO.
 *
 * /api/dev (local dev processes) stays 503 here: the hosted preview is a preview
 * SLOT, released from the saved revision by the worker's /api/preview (#2895,
 * studio-preview.ts), so nothing in the sandbox has to run or be exposed.
 */
import { turnSandbox, turnStep, watchTurnStream, type StudioAccessEnv } from './studio-access.js';
import { DurableObject } from 'cloudflare:workers';
import { getSandbox, type Sandbox } from '@cloudflare/sandbox';
import {
	AiSdkGenerator,
	historyMarker,
	type BuildEvent,
	type VerticalGenerator,
} from '@substrat-run/builder-generator';
import {
	checkModel,
	ContainerWorkspace,
	gateReport,
	modelEmitWarning,
	runGates,
	runTurn,
	runTurnLoop,
	snapshotWorkspace,
	standaloneGates,
	workspaceBrief,
	type SandboxLike,
	type TurnResult,
	type Workspace,
} from '@substrat-run/builder-workspace/edge';
import { beforeDeadline, BUILD_COMMAND_TIMEOUT_MS, BUILD_LIFETIME_MS, BUILD_POLL_MS, BUILD_WAIT_MS, BuildLifetimeExpired, BuildQueue, BuildWaitExpired, busyDetail, busyRefusal, commandBudget, CommandTimedOut, type Occupant } from './build-queue.js';
import { paymentPause } from './billing-standing.js';
import { isNoCapacity, NoBuildCapacity } from './build-capacity.js';
import { abandonedRecord, AcceptedBuilds, ACCEPTED_ATTEMPTS, ACCEPTED_HEARTBEAT_MS, handedOverRecord, publishedOf, queueWaitMs, refusedForGood, startWindowMs, type AbandonReason, type AcceptedBuild, type DeliveryOutcome } from './accepted-builds.js';
import { dropRelease, keepRelease, keptRelease } from './kept-release.js';
import { CheckRunReporter, CheckRunsRefused, checkRunTarget } from './check-runs.js';
import { dropSource, dropUnfinished, keepSource, SourceNotKept, stagedDirectory, stageKeptSource } from './kept-source.js';
import { streamedScalarsDiffer } from './streamed-scalars.js';
import { readStreamedSource, StreamedSourceRefused } from './streamed-source.js';
import { acceptInterrupted, BUILD_ID_HEADER, BuildLog, buildIdFrom, errorDetail, failureDetail, interruptedRecord, interruptionOf, isBuildId, invalidFields, orBuildFailure, RECORD_INDEX, RECORD_PREFIX, retained, ulid, type BuildRecord } from './build-log.js';
import { editToolFor, resolveAutoSpec, samplingFor } from './model-pairs.js';
import {
	orUnhandled,
	problemResponse,
	providerMessage,
	providerRefusal,
	refuse,
	turnFailure,
	sourceBuildFailure,
	SourceBuildError,
	diagnosedResponse,
} from './problem.js';
import type { BuildPhase } from './phase.js';
import { openReferences } from './reference.js';
import { layProject } from './setup.js';
import {
	buildWriteGuard,
	buildContext,
	detectPhase,
	interviewWriteGuard,
	isSpecPhase,
	modelWriteGuard,
	scenarioWriteGuard,
	skillsForPhase,
	SKILL_MANIFEST,
	stepCeilingFor,
	PASS_TOKEN_BUDGET,
} from './phase.js';
import { explainProviderFailure } from '@substrat-run/model-providers';
import {
	hostedProviderCatalog,
	listModelsHosted,
	resolveModelHosted,
	type ProviderSecrets,
} from './providers-worker.js';
import { reportTurnUsage } from './metering.js';
import { restoreWork, snapshotDue, workIn } from './progress.js';
import { digestOf, readRecord, TurnRecord, type TurnOutcome } from './record.js';
import { underProject, withinProject } from './project-path.js';
import { projectStorageKeys, withoutProject } from './project-removal.js';
import { markProjectRemoved, studioSenderOf } from './record-retention.js';
import { eraseSenderInChat, plainHistory, senderInChat, type HistoryEntry } from './history-erasure.js';
import { noteAgentForErasure, type AgentErasure } from './sender-erasure.js';
import { deleteProject, deleteWorkspace, RemovalGate, workspaceContents, type ProjectHold } from './scope-workspace.js';
import { associationPlan, cloneRepository, repointed, repositoryStatus, unfinishedChats, type HostedBefore } from './project-repository.js';
import { BUILDER_LOGIN_FIELD, KEEPS_PLACE_HEADER, PLATFORM_SWITCHES_HEADER, studioBuilderLogin, type StudioBuilderLogin, BUILT_FOR_SCOPE_HEADER, PUSHED_BY_HEADER, STUDIO_BUILDER_ANSWER_TTL_MS, containerLabels, githubCheckRunsAnswer, SOURCE_STREAM_TYPE, sourceBuildRequest, scopeId as scopeIdSchema, tenantId as tenantIdSchema, projectRepository, repositoryAssociationRequest, type RepositoryAssociation, type SourceBuildRequest, type ProjectRepository } from '@substrat-run/contracts';
import { collectRelease, RELEASE_DIR } from './release-files.js';
import { surfaceRefusalIn, SurfaceRefused } from './surface-refusal.js';
import { projectChecksPlan, runProjectChecks, SEAL_RELEASE } from './project-checks.js';
import { MemoryTurns, stageSnapshot } from './submitted-source.js';
import { assertPnpmLockfile, checkedExec, checkoutBranch, checkoutRepository, mergeIntoBase, remoteTip, repositoryAccess, repositoryGit, restorableOnto, saveRepository, shellQuote, type Settled, unfinishedPreparation } from './repositories.js';
import { ensureRepository, saveBuildSnapshot, snapshotRepositoryName } from './build-snapshots.js';
import { HeldBuilderAnswers, HeldSignIns, reasonOf } from './tenant-sign-in.js';
import { placeContext, type StudioPlace } from './scope-studio.js';
import { studioPlaneClient } from './teams.js';
import { buildsPlatformHost, buildsRoutesFacets, buildsScopeFacets, studioDeclaresSupervisedScopes, switchesDisagree } from './scope-facets-switch.js';
import { chatStatus, chatStorageKeys, compareUrl, newChat, openChanges, titleFrom, withChats, withoutChat, type ChatEntry } from './chats.js';

const REPO = '/workspace';
const TOOLCHAIN = '/workspace/substrat';
const PROJECTS = 'projects';
/** How long one check-run report waits on the control plane, which waits on GitHub. */
const CHECK_RUN_SEND_TIMEOUT_MS = 20_000;

interface Env extends ProviderSecrets, StudioAccessEnv {
	Sandbox: DurableObjectNamespace<Sandbox>;
	/** Source builds' containers, a class of their own with its own cap (#2954, build-capacity.ts). */
	BuildSandbox: DurableObjectNamespace<Sandbox>;
	ARTIFACTS: Artifacts;
	CONTROL_PLANE_SVC: Fetcher;
	CP_SERVICE_TOKEN?: string;
	/**
	 * `on` reports an accepted build of a pinned revision of a GitHub project to that repository as
	 * check runs (#2957, check-runs.ts). Unset, or anything else, reports nothing: the App needs
	 * `Checks: write`, which an installation approved before it does not grant.
	 */
	GITHUB_CHECK_RUNS?: string;
	/**
	 * `on` builds a release whose entry declares supervised scopes (#3466), its facet packaged beside it
	 * (`entryVerdict`'s `scopeFacets`). Unset, or anything else, refuses one as before. Turned on only
	 * with the control plane's own switch of the same name: a plane without it refuses the release
	 * anyway, and an older one would deploy it with no loader.
	 */
	SCOPE_FACETS?: string;
	/**
	 * `on`, beside `SCOPE_FACETS`, makes the studio declare a new app's scopes supervised
	 * (`scope-facets-switch.ts`). Unset, or anything else, leaves a new app's scopes as objects. Its own
	 * switch so production can build a pilot's supervised release without changing every new app.
	 */
	STUDIO_SUPERVISED_SCOPES?: string;
	/**
	 * `on`, beside `SCOPE_FACETS`, builds a release whose routes run in their facet (RFC §6.4,
	 * `entryVerdict`'s `routesFacets`). Set in no environment; turned on only with the control plane's
	 * `ROUTES_FACETS` (`scope-facets-switch.ts`).
	 */
	ROUTES_FACETS?: string;
	/**
	 * `on`, beside `SCOPE_FACETS` and `ROUTES_FACETS`, builds a release that runs on the platform's own host
	 * (`entryVerdict`'s `platformHost`). Set in no environment; turned on only with the control plane's
	 * `PLATFORM_HOST`.
	 */
	PLATFORM_HOST?: string;
	/** The studio's own kernel scope (#646) — usage metering lives here. */
	SCOPE: DurableObjectNamespace;
}

interface ProjectEntry {
	id: string;
	name: string;
	nameSource: 'auto' | 'ai' | 'user';
	slug: string;
	repository: ProjectRepository;
	directory: string;
	/** The base branch's commit as last known here: what a release builds (chats.ts). */
	revision?: string;
	dir: string;
	createdAt: string;
	updatedAt: string;
	/** Each a line of work on its own branch; unset on a project from before chats (chats.ts). */
	chats?: ChatEntry[];
	currentChatId?: string;
	/** The hosted repository it built from before the owner re-pointed it (project-repository.ts). */
	hostedBefore?: HostedBefore;
	/**
	 * Somebody worked on it here: an agent turn, or a file saved in the editor. Set only by this agent
	 * and never cleared. A project from before the field is judged by its chats (`#madeHere`).
	 */
	madeHere?: true;
}

interface Registry {
	currentId: string | null;
	projects: ProjectEntry[];
	/** The verticals whose removed hosted project was worked on here (`ProjectEntry.madeHere`), by slug. */
	removedMadeHere?: string[];
}

interface ProjectState {
	/** Each user entry says whose it is (history-erasure.ts); only role and text leave the agent. */
	history: HistoryEntry[];
	turnNo: number;
	/** Red-gate report carried into the next turn's context (H5) — unset while green. */
	lastGateReport?: string;
}

/**
 * Bridge the real sandbox stub to the structural slice ContainerWorkspace takes. A source
 * build passes its `deadline` (epoch ms): every command then runs within what is left of the
 * build's lifetime, and a file read or write is refused once it is spent (#3259).
 */
function sandboxLike(sb: Sandbox, deadline?: number): SandboxLike {
	const bounded = <T>(work: () => Promise<T>) => (deadline === undefined ? work() : beforeDeadline(deadline, work));
	return {
		exec: async (cmd, opts) => {
			const timeout = deadline === undefined ? undefined : commandBudget(deadline, Date.now());
			const started = Date.now();
			const r = await sb.exec(cmd, { ...(opts?.cwd ? { cwd: opts.cwd } : {}), ...(timeout ? { timeout } : {}) }).catch((error: unknown) => {
				// Told by the clock: the sandbox's error for a timeout reads like that of a lost container.
				if (timeout === undefined || Date.now() - started < timeout) throw error;
				throw timeout < BUILD_COMMAND_TIMEOUT_MS ? new BuildLifetimeExpired() : new CommandTimedOut();
			});
			return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode };
		},
		readFile: async (path) => {
			const r = await bounded(() => sb.readFile(path));
			return typeof r === 'string' ? r : { content: (r as { content: string }).content };
		},
		writeFile: async (path, content) => await bounded(() => sb.writeFile(path, content)),
		mkdir: async (path, opts) => await sb.mkdir(path, opts),
		listFiles: async (path) => {
			const r = (await sb.listFiles(path)) as unknown;
			if (Array.isArray(r)) return r as string[];
			const files = (r as { files?: Array<{ name: string; type?: string }> }).files ?? [];
			return { files };
		},
		// hostname is REQUIRED by the SDK (preview URLs hang off it). Until the
		// hosted dev/preview endpoint lands this is only exercised by future code,
		// but the bridge must be honest about the contract now.
		exposePort: async (port, opts) =>
			(await sb.exposePort(port, { hostname: opts?.hostname ?? 'builder.substrat.net' })) as {
				url: string;
			},
	};
}

/** What the person reads in the chat when its work was combined with a change made elsewhere (repositories.ts). */
/** Unsaved work put back over a version of the chat someone else changed after it was kept. */
const RESTORED_OVER_NEWER = 'Your unsaved work in this chat was put back from a copy kept before its last container stopped, onto a version of this chat that was changed elsewhere after that copy was made. Where both changed the same file, your copy is shown, so some of those other changes may look undone: check the changes before you save.';

function settledNotice(outcome: Settled): string {
	const work = 'carried' in outcome && outcome.carried ? ' Your unsaved edits were saved with it.' : '';
	if (outcome.how === 'merged') {
		return `Changes made to this chat elsewhere were combined with your work in it, so some files may have changed on their own. Nothing was lost.${work}`;
	}
	if (outcome.how === 'set-aside') {
		return `Your work in this chat could not be combined with a change made to the same chat elsewhere. Nothing was deleted: your work is kept on the branch "${outcome.branch}", and this chat now goes on from the other version.${work}`;
	}
	if (outcome.why === 'set-aside') {
		return 'Changes made to this chat elsewhere could not be combined with your work, and your work could not be put on a branch of its own yet, so nothing was changed. Your work is still here and nothing was lost; this is tried again the next time the chat is opened.';
	}
	return 'Changes were made to this chat elsewhere, and your unsaved edits could not be saved to combine them yet. Your edits are still here, and nothing was lost; they are combined the next time the chat opens with everything saved.';
}

export class BuilderAgent extends DurableObject<Env> {
	/**
	 * The running studio operation, named for the refusal a second one gets. Builds do not take
	 * it (#2795): they queue in `#builds`.
	 */
	#occupant: Occupant | null = null;
	/** The vertical the running studio operation works on, once it knows — a build of it waits. */
	#studioSlug: string | null = null;
	/** Keeps the builds a request is held for and the deletion of the whole workspace apart. */
	#removal = new RemovalGate();
	#builds = new BuildQueue();
	/** The builds whose submitted snapshot is being kept now (kept-source.ts). A reset empties it. */
	#keeping = new Set<string>();
	/** Builds accepted without a waiting client, run from the alarm (#2951, accepted-builds.ts). */
	#accepted = new AcceptedBuilds(this.ctx.storage, {
		run: async (build) => {
			// The object is named by its tenant, so a request that set it set the same value.
			this.#tenant ||= build.tenant;
			await this.#queueCheckRuns(build);
			try {
				// A start lost while it kept its release leaves part of one, a scope builder's login in it (#4443).
				// Before this start and not after it: a build that has ended may not throw, or it is built again.
				if (build.attempts > 1) await dropRelease(this.ctx.storage, build.buildId);
				const release = await this.#build(build.slug, build.request, build.buildId, { attempt: build.attempts, requeueOnWait: true, startBy: build.acceptedAt + startWindowMs(build), submitted: build.submitted, login: build.login }, undefined, false, build.planeSwitches);
				// A failed build has recorded its own outcome; a built one keeps its release to hand over.
				if (!release.ok) {
					void this.#flushCheckRuns();
					return 'finished';
				}
				await keepRelease(this.ctx.storage, build.buildId, release);
				return 'built';
			} catch (error) {
				if (error instanceof BuildWaitExpired) return 'requeue';
				// Every container for builds is taken: the build waits for one rather than being lost (#2954).
				if (isNoCapacity(error)) throw new NoBuildCapacity(error);
				throw error;
			}
		},
		deliver: async (build) => {
			const outcome = await this.#deliverAccepted(build);
			if (outcome === 'finished') void this.#flushCheckRuns();
			return outcome;
		},
		// D-88: a build whose team's changes are paused is held, not started (billing-standing.ts).
		paused: (build) => paymentPause((path, init) => {
			const headers = new Headers(init?.headers);
			headers.set('x-service-token', this.env.CP_SERVICE_TOKEN ?? '');
			return this.env.CONTROL_PLANE_SVC.fetch(`https://control-plane/api${path}`, { ...init, headers });
		}, build.tenant),
		// A build waiting for a container says so on its record, once for each time it waits (#2954).
		queued: async (build, reason) => {
			const key = `${RECORD_PREFIX}${build.buildId}`;
			const record = await this.ctx.storage.get<BuildRecord>(key);
			if (!record || record.outcome !== 'building' || record.steps.at(-1)?.step === reason) return;
			await this.ctx.storage.put(key, { ...record, steps: [...record.steps, { step: reason, startedAt: new Date().toISOString(), commands: [] }] });
		},
		abandon: async (build, reason) => {
			try {
				await this.#abandonAccepted(build, reason);
			} finally {
				void this.#flushCheckRuns();
			}
		},
		// A submitted snapshot, kept from acceptance until the build no longer needs it (kept-source.ts).
		source: {
			keep: async (buildId, snapshot) => {
				// What a reset cut short has no build to drop it, so the next keep does.
				await dropUnfinished(this.ctx.storage, this.#keeping);
				this.#keeping.add(buildId);
				try {
					await keepSource(this.ctx.storage, buildId, snapshot);
				} finally {
					this.#keeping.delete(buildId);
				}
			},
			drop: (buildId) => dropSource(this.ctx.storage, buildId),
		},
	});
	/** An eligible accepted build's check runs on GitHub, sent through the control plane (#2957, check-runs.ts). */
	#checkRuns = new CheckRunReporter(this.ctx.storage, {
		record: (buildId) => this.ctx.storage.get<BuildRecord>(`${RECORD_PREFIX}${buildId}`),
		send: async (request) => {
			const response = await this.env.CONTROL_PLANE_SVC.fetch('https://control-plane/api/source/github-check-runs', {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-service-token': this.env.CP_SERVICE_TOKEN ?? '' },
				body: JSON.stringify(request),
				signal: AbortSignal.timeout(CHECK_RUN_SEND_TIMEOUT_MS),
			});
			// A 4xx other than a conflict or a rate limit is the control plane's answer for good.
			if (response.status >= 400 && response.status < 500 && response.status !== 409 && response.status !== 429) {
				throw new CheckRunsRefused(`the control plane answered ${response.status}`);
			}
			if (!response.ok) throw new Error(`the control plane answered ${response.status}`);
			return githubCheckRunsAnswer.parse(await response.json());
		},
	});

	/** Queues an accepted build's check runs when it is eligible (`checkRunTarget`), and sends its start. */
	async #queueCheckRuns(build: AcceptedBuild): Promise<void> {
		try {
			const entry = (await this.#registry()).projects.find((p) => p.slug === build.slug);
			const target = checkRunTarget({
				enabled: this.env.GITHUB_CHECK_RUNS,
				tenantId: build.tenant,
				revision: build.request.revision,
				submitted: build.submitted !== undefined,
				repository: entry?.repository,
			});
			if (!target) return;
			await this.#checkRuns.queue(build.buildId, target);
			void this.#flushCheckRuns();
		} catch (error) {
			// A report must not stop a build.
			console.error('source.build.checks.queue_failed', { buildId: build.buildId, cause: interruptionOf(error) }, error);
		}
	}

	/** The running turn's kill switch (POST /api/abort) — null while idle. */
	#abort: AbortController | null = null;
	#skills: Map<string, string> | null = null;

	// ── storage (keys mirror the local .builder/ files) ───────────────────────

	async #registry(): Promise<Registry> {
		return (
			((await this.ctx.storage.get('source-registry')) as Registry | undefined) ?? {
				currentId: null,
				projects: [],
			}
		);
	}

	async #save(reg: Registry): Promise<void> {
		await this.ctx.storage.put('source-registry', reg);
	}

	/**
	 * Write one project entry into the registry as it is NOW. A registry read before a long
	 * await is stale by the time it is saved: a build of another vertical may have added or
	 * updated its own entry meanwhile (#2795), and saving the old copy would drop that. A copy read
	 * before the project was re-pointed is not written at all: it would point it back (#2953).
	 */
	async #putEntry(entry: ProjectEntry, revoked?: AbortSignal): Promise<void> {
		const reg = await this.#registry();
		revoked?.throwIfAborted();
		reg.projects = reg.projects.map((p) => p.id === entry.id && p.repository.kind === entry.repository.kind
			// A copy read before the project was worked on here does not take that back.
			? (p.madeHere ? { ...entry, madeHere: true as const } : entry)
			: p);
		await this.#save(reg);
	}

	/**
	 * Claim the studio for an operation on `entry`. A running build of the same vertical
	 * refuses it, as a studio operation already refuses a second one; other builds do not.
	 */
	#claimStudio(entry: ProjectEntry): Response | null {
		// The busy refusal's own words, so the studio waits a build out as it waits out a turn.
		const build = this.#builds.occupant(entry.slug);
		if (build) return busyRefusal(build, Date.now());
		this.#studioSlug = entry.slug;
		return null;
	}

	/** How `scope-workspace.ts` deletes one of this agent's projects. */
	#projectHold(): ProjectHold<ProjectEntry> {
		return {
			repositories: this.env.ARTIFACTS,
			destroySandbox: (entry) => this.#sandboxPair(entry).raw.destroy(),
			// The record threads its chats point at; a project from before chats keeps its under its own id.
			markRemoved: async (entry) => {
				const keys = [...new Set([entry.id, ...(entry.chats?.map((c) => c.id) ?? [])])].map((id) => `record:${id}`);
				// The first 500: the project's turn rows name every thread it wrote to, which the purge reads too.
				const threads = [...(await this.ctx.storage.get<string>(keys)).values()].slice(0, 500);
				await markProjectRemoved(this.env, { projectId: entry.id, tenantId: this.#tenant, agentId: this.ctx.id.toString(), threadIds: threads });
			},
			forget: async (entry) => {
				// Marked while its chats can still say so: a removal that stops below is repeated without them.
				const made = entry.repository.kind === 'artifacts' && await this.#madeHere(entry);
				if (made) await this.#markMadeHere(entry);
				await this.ctx.storage.delete(projectStorageKeys(entry.id, entry.chats?.map((c) => c.id)));
				// Read again: a build of another vertical may have written its entry meanwhile.
				const next = withoutProject<ProjectEntry, Registry>(await this.#registry(), entry.id);
				if (!next) return;
				if (made) next.registry.removedMadeHere = [...new Set([...(next.registry.removedMadeHere ?? []), entry.slug])];
				await this.#save(next.registry);
			},
		};
	}

	/** Whether this agent has told the studio scope it holds attributed history, this isolate. */
	#notedForErasure = false;

	/**
	 * #4379: tell the studio scope this agent holds history naming a sender, so an erasure finds it.
	 * Best-effort, like the record: a turn never fails on it, and the next turn tries again.
	 */
	async #noteForErasure(): Promise<void> {
		if (this.#notedForErasure) return;
		// Best-effort, and never a turn's failure: an agent not noted is still reached through its team.
		try {
			await noteAgentForErasure(this.env, { agentId: this.ctx.id.toString(), tenantId: this.#tenant });
			this.#notedForErasure = true;
		} catch (err) {
			console.error('studio.agent.note_failed', { tenantId: this.#tenant }, err);
		}
	}

	/**
	 * #4379: one sender's words in this agent's chats, counted or erased. An erasure waits for a turn
	 * to end (409): the turn holds its chat's history and title and writes them back when it ends,
	 * which would put the words back. A count reads only. Every chat is judged whole, and a repeat
	 * erases nothing.
	 */
	async #senderErasure(req: Request): Promise<Response> {
		const { sender, apply } = (await req.json().catch(() => ({}))) as { sender?: unknown; apply?: unknown };
		if (typeof sender !== 'string' || !/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(sender)) return refuse(400, 'sender is required');
		if (apply === true && this.#busy) return this.#refuseBusy();
		const reg = await this.#registry();
		const answer: AgentErasure = { projects: [], unattributedEntries: 0, unattributedTitles: 0 };
		let registryChanged = false;
		for (const [i, found] of reg.projects.entries()) {
			const { entry } = withChats(found);
			const chats: ChatEntry[] = [];
			let entries = 0;
			let titles = 0;
			let entryChanged = false;
			for (const chat of entry.chats!) {
				const state = await this.#state(chat.id);
				const seen = senderInChat(state.history, chat, sender);
				answer.unattributedEntries += seen.unattributedEntries;
				if (seen.unattributedTitle) answer.unattributedTitles += 1;
				entries += seen.entries;
				if (seen.title) titles += 1;
				if (apply !== true) {
					chats.push(chat);
					continue;
				}
				const out = eraseSenderInChat(state.history, chat, sender);
				if (out.erased.entries) await this.ctx.storage.put(`state:${chat.id}`, { ...state, history: out.history });
				if (out.chat !== chat) entryChanged = true;
				chats.push(out.chat);
			}
			if (entries || titles) answer.projects.push({ projectId: entry.id, entries, titles });
			if (entryChanged) {
				reg.projects[i] = { ...entry, chats };
				registryChanged = true;
			}
		}
		if (registryChanged) await this.#save(reg);
		return json(200, answer);
	}

	get #busy(): boolean {
		return this.#occupant !== null;
	}

	#occupy(what: string): void {
		this.#occupant = { what, since: Date.now() };
	}

	/** The 409 an operation gets while another holds the studio. */
	#refuseBusy(prefix?: string): Response {
		return busyRefusal(this.#occupant, Date.now(), prefix);
	}

	#releaseStudio(): void {
		this.#occupant = null;
		this.#studioSlug = null;
	}

	async #state(id: string): Promise<ProjectState> {
		return (
			((await this.ctx.storage.get(`state:${id}`)) as ProjectState | undefined) ?? {
				history: [],
				turnNo: 0,
			}
		);
	}

	/** Record that somebody works on the project here. Written once. */
	async #markMadeHere(entry: ProjectEntry): Promise<void> {
		if (entry.madeHere) return;
		entry.madeHere = true;
		await this.#putEntry(entry);
	}

	/** Whether anybody has worked on the project here; one from before the mark is judged by its turns. */
	async #madeHere(entry: ProjectEntry): Promise<boolean> {
		if (entry.madeHere) return true;
		for (const chat of withChats(entry).entry.chats ?? []) {
			if ((await this.#state(chat.id)).turnNo > 0) return true;
		}
		return false;
	}

	/** The current project and its current chat — every studio route works on that pair. */
	async #current(): Promise<{ entry: ProjectEntry; chat: ChatEntry }> {
		const reg = await this.#registry();
		const found = reg.projects.find((p) => p.id === reg.currentId) ?? reg.projects[0]
			?? await this.#createProject('Untitled', `${this.#tenantSlug || this.#tenant}/draft-${ulid().toLowerCase()}`);
		const { entry, chat, changed } = withChats(found);
		if (changed) await this.#putEntry(entry);
		return { entry, chat };
	}

	// ── execution plumbing ────────────────────────────────────────────────────

	/** One sandbox per project — its DO id is the project ULID (§7.1). The raw
	 * stub is kept alongside the bridged slice for file transfer and container lifecycle. */
	#sandboxPair(entry: Pick<ProjectEntry, 'id' | 'slug'>): { sb: SandboxLike; raw: Sandbox } {
		// Past the 10-minute default: a model can think that long between two tool calls, and
		// nothing but a request to the container counts as activity.
		const raw = getSandbox(this.env.Sandbox, `source-project:${entry.id}`, { sleepAfter: '30m', labels: containerLabels(this.#tenant, entry.slug) });
		return { sb: sandboxLike(raw), raw };
	}

	#sandbox(entry: Pick<ProjectEntry, 'id' | 'slug'>): SandboxLike {
		return this.#sandboxPair(entry).sb;
	}

	// ── D-66: one source repository per project ────────────────────────────

	async #createProject(name: string, slug: string, repository?: ProjectRepository, select = true): Promise<ProjectEntry> {
		let reg = await this.#registry();
		if (reg.projects.some((p) => p.slug === slug)) throw new SourceBuildError('project already exists for this vertical');
		const id = ulid();
		if (!repository) {
			const created = await this.env.ARTIFACTS.create(`project-${id.toLowerCase()}`, { setDefaultBranch: 'main' });
			repository = { kind: 'artifacts', name: created.name, remote: created.remote, branch: 'main' };
		}
		const directory = repository.kind === 'github' ? repository.directory : '.';
		const now = new Date().toISOString();
		const entry: ProjectEntry = {
			id, name, slug, nameSource: name === 'Untitled' ? 'auto' : 'user', repository, directory,
			dir: `${PROJECTS}/${id}${directory === '.' ? '' : `/${directory}`}`,
			createdAt: now, updatedAt: now,
		};
		reg = await this.#registry();
		if (reg.projects.some((p) => p.slug === slug)) throw new SourceBuildError('project already exists for this vertical');
		reg.projects.push(entry);
		if (select) reg.currentId = id;
		await this.#save(reg);
		return entry;
	}

	/**
	 * Which repository a vertical's project builds from, and, on a PUT, the `github` project a
	 * connected repository becomes when the vertical has none (project-repository.ts). The tenant
	 * is the control plane's, after its ownership check; the repository is checked readable through
	 * the tenant's own GitHub connection before anything changes. Never selects the project in the
	 * studio, and re-points one that exists only when the request names it (`#repoint`).
	 */
	async #projectRepository(req: Request, url: URL): Promise<Response> {
		if (req.method === 'GET' || req.method === 'POST') {
			const slug = url.searchParams.get('slug');
			if (!slug) return refuse(400, 'slug is required');
			const project = (await this.#registry()).projects.find((p) => p.slug === slug);
			if (req.method === 'POST') {
				if (!project || project.id !== url.searchParams.get('projectId')) return refuse(409, 'Project changed. Try again.');
				try {
					return await cloneRepository(this.env.ARTIFACTS, project);
				} catch {
					return refuse(502, 'Could not issue repository access.');
				}
			}
			// Its chats are read only for a caller that asks where the vertical was made.
			const made = url.searchParams.get('made') === '1'
				? { project: !!project && await this.#madeHere(project), removed: (await this.#registry()).removedMadeHere?.includes(slug) ?? false }
				: undefined;
			return json(200, { outcome: 'unchanged', status: repositoryStatus(project, made) });
		}
		if (req.method !== 'PUT') return refuse(405, 'method not allowed');
		const body = await req.json().catch(() => null) as { slug?: unknown; name?: unknown; association?: unknown } | null;
		if (typeof body?.slug !== 'string' || !body.slug) return refuse(400, 'slug is required');
		const slug = body.slug;
		const wanted = repositoryAssociationRequest.safeParse(body.association);
		if (!wanted.success) return refuse(400, `invalid repository association (${invalidFields(wanted.error.issues).join(', ')})`);
		// A build of this vertical may create its project as it runs; the association waits it out.
		const build = this.#builds.occupant(slug);
		if (build) return busyRefusal(build, Date.now());
		if (this.#busy && this.#studioSlug === slug) return this.#refuseBusy();
		const project = (await this.#registry()).projects.find((p) => p.slug === slug);
		const plan = associationPlan(project, wanted.data);
		if (project && 'repoint' in plan) return this.#repoint(project, plan.repoint);
		if (!('create' in plan)) return json(200, { ...plan, status: repositoryStatus(project) });
		try {
			await this.#access({ repository: plan.create } as ProjectEntry, 'read', this.#tenant);
			const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : slug.split('/').pop() ?? slug;
			const created = await this.#createProject(name, slug, plan.create, false);
			return json(200, { outcome: 'created', status: repositoryStatus(created) });
		} catch (error) {
			// Not connected, not readable, or a project created meanwhile: the sentence, never a 500.
			if (error instanceof SourceBuildError) return refuse(409, sourceBuildFailure(error));
			throw error;
		}
	}

	/**
	 * Build a hosted project from the team's GitHub repository from now on. It holds the studio, so no
	 * turn or save runs and a build of the vertical waits. The sandbox goes before the project is
	 * written: its checkout has the hosted repository's history, which the next save would otherwise
	 * push to GitHub, so a sandbox that will not stop refuses the change.
	 */
	async #repoint(project: ProjectEntry, wanted: RepositoryAssociation): Promise<Response> {
		if (this.#busy) return this.#refuseBusy();
		const building = this.#claimStudio(project);
		if (building) return building;
		this.#occupy(`moving project "${project.name}" to GitHub`);
		try {
			const { entry } = withChats(project);
			const chats = entry.chats ?? [];
			const stored = new Map(await Promise.all(chats.map(async (c) => [c.id, await this.ctx.storage.get<string>(this.#snapshotKey(c))] as const)));
			const reason = unfinishedChats(chats, stored);
			if (reason) return json(200, { outcome: 'refused', status: repositoryStatus(project), reason });
			const next = repointed(entry, wanted, `${PROJECTS}/${entry.id}`, new Date().toISOString());
			await this.#access(next, 'read', this.#tenant);
			const { raw } = this.#sandboxPair(entry);
			try {
				await raw.destroy();
			} catch (error) {
				console.error('source.repoint.sandbox_failed', { projectId: entry.id }, error);
				return refuse(502, 'The studio’s sandbox for this project could not be stopped, so nothing was changed. Try again.');
			}
			const reg = await this.#registry();
			reg.projects = reg.projects.map((p) => p.id === next.id ? next : p);
			await Promise.all([this.#save(reg), this.ctx.storage.delete(chats.map((c) => this.#snapshotKey(c)))]);
			// A file read meanwhile may have checked the hosted repository out again.
			await raw.destroy().catch(() => undefined);
			return json(200, { outcome: 'repointed', status: repositoryStatus(next) });
		} catch (error) {
			if (error instanceof SourceBuildError) return refuse(409, sourceBuildFailure(error));
			throw error;
		} finally { this.#releaseStudio(); }
	}

	async #access(entry: ProjectEntry, scope: 'read' | 'write', tenant: string, revoked?: AbortSignal) {
		return repositoryAccess(this.env.ARTIFACTS, entry.repository, scope, async (owner, repo, permission) => {
			const response = await this.env.CONTROL_PLANE_SVC.fetch('https://control-plane/api/source/github-access', {
				method: 'POST', headers: { 'content-type': 'application/json', 'x-service-token': this.env.CP_SERVICE_TOKEN ?? '' },
				body: JSON.stringify({ tenantId: tenant, owner, repo, scope: permission }),
			});
			if (!response.ok) throw new SourceBuildError(`GitHub repository access refused (${response.status}); check the team connection and repository permissions`);
			return response.json() as Promise<{ remote: string; token: string }>;
		}, revoked);
	}

	#tenant = '';
	/** D-94: the studio's sign-ins at the issuers this tenant's scopes sign in at (tenant-sign-in.ts). */
	#heldSignIns = new HeldSignIns(this.ctx.storage);
	#builderAnswers = new HeldBuilderAnswers(STUDIO_BUILDER_ANSWER_TTL_MS);
	#tenantSlug = '';
	/** A submitted source being read and staged, or a release being collected: one at a time (submitted-source.ts). */
	#memoryTurns = new MemoryTurns();
	#repoRoot(entry: ProjectEntry): string { return `${REPO}/${PROJECTS}/${entry.id}`; }

	async #hasRepository(pair: { sb: SandboxLike }, entry: ProjectEntry): Promise<boolean> {
		return (await pair.sb.exec(`test -d ${shellQuote(`${this.#repoRoot(entry)}/.git`)}`)).exitCode === 0;
	}

	/**
	 * The repository on the sandbox's disk, and on a fresh checkout any uncommitted work the
	 * last container took with it. Every route that reaches the sandbox comes through here, so
	 * this is the one place that sees the loss: the next caller finds a repository. Returns how
	 * many files that work changed.
	 */
	async #restoreProject(pair: { sb: SandboxLike; raw: Sandbox }, entry: ProjectEntry, chat: ChatEntry, told?: (text: string) => void): Promise<number> {
		const root = this.#repoRoot(entry);
		// One checkout per project, on the current chat's branch. The chat it leaves keeps its
		// unfinished work in its own snapshot, put back by `restore` when that chat is next opened.
		// A switch that stopped before its restore finished is repeated whole (#4693).
		// A stopped preparation of another chat that only that chat can finish (its carried edits,
		// its combine's push and notice) is finished first, under that chat: never under this one.
		const owed = await unfinishedPreparation(pair.sb, root);
		const other = owed && owed !== chat.branch ? entry.chats?.find((c) => c.branch === owed) : undefined;
		if (other) await this.#restoreProject(pair, entry, other);
		let restored = 0;
		const notify = async (text: string) => {
			// In the conversation, where the person reads it on any route; once, though a stopped switch repeats this.
			const state = await this.#state(chat.id);
			if (state.history.at(-1)?.text !== text) {
				state.history.push({ role: 'assistant', text });
				await this.ctx.storage.put(`state:${chat.id}`, state);
			}
			told?.(text);
		};
		const { fromBase } = await checkoutBranch(pair.sb, await this.#access(entry, 'read', this.#tenant), root, chat.branch, entry.repository.branch, {
			park: async (branch) => {
				const left = entry.chats?.find((c) => c.branch === branch);
				// The tree is discarded next, so work that could not be saved stops the switch here.
				if (left && !(await this.#saveSnapshot(pair.sb, entry, left, 'work'))) {
					throw new Error(`the unsaved work of chat "${left.title}" could not be saved, so it stays open`);
				}
			},
			publish: async (commit, name) => {
				const access = await this.#access(entry, 'write', this.#tenant);
				await repositoryGit(pair.sb, access, ['push', access.remote, `${commit}:refs/heads/${name}`], root);
			},
			settled: async (outcome) => { await notify(settledNotice(outcome)); },
			workHead: async () => workIn(await this.ctx.storage.get<string>(this.#snapshotKey(chat)))?.head ?? null,
			carried: async () => { await this.ctx.storage.delete(this.#snapshotKey(chat)); },
			// The editor and the file pane read this copy without the sandbox. A tree held only here
			// is stored as work, so a lost container puts it back; a failed save keeps the old copy.
			replaced: async (only) => { await this.#saveSnapshot(pair.sb, entry, chat, only ? 'work' : 'commit'); },
			restore: async (readOn) => {
				const work = workIn(await this.ctx.storage.get<string>(this.#snapshotKey(chat)));
				const fits = work && (readOn ? work.head === readOn : await restorableOnto(pair.sb, root, work.head));
				restored = fits ? await restoreWork(this.#sourceWs(pair.sb, entry), entry.directory, work) : 0;
				// Read on a commit this checkout does not have (it went with its container), and put
				// back whole over one committed after it was read: where both changed a file, the copy
				// wins, so the other writer's change looks undone among the person's edits.
				if (restored && work?.head && work.generatedAt && !readOn
					&& (await pair.sb.exec(`git cat-file -e ${shellQuote(`${work.head}^{commit}`)}`, { cwd: root })).exitCode !== 0) {
					const at = (await pair.sb.exec('git log -1 --format=%cI', { cwd: root })).stdout.trim();
					if (at && Date.parse(at) > Date.parse(work.generatedAt)) await notify(RESTORED_OVER_NEWER);
				}
			},
		});
		const head = await pair.sb.exec('git rev-parse --verify HEAD', { cwd: root });
		const at = head.exitCode === 0 ? head.stdout.trim() : null;
		if (at && (chat.revision !== at || (fromBase && chat.startRevision !== at))) {
			chat.revision = at;
			if (fromBase) chat.startRevision = at;
			await this.#putEntry(entry);
		}
		return restored;
	}

	/** Push the chat's commit to the chat's branch — never the base (chats.ts). */
	async #saveSource(pair: { sb: SandboxLike }, entry: ProjectEntry, chat: ChatEntry, revoked?: AbortSignal): Promise<void> {
		revoked?.throwIfAborted();
		const access = await this.#access(entry, 'write', this.#tenant, revoked);
		chat.revision = await saveRepository(pair.sb, access, this.#repoRoot(entry), chat.branch, revoked);
		// A confirmed turn push supersedes the recovery tree even if permission
		// was lost in flight. Editor saves instead patch the existing snapshot.
		if (revoked) await this.ctx.storage.delete(this.#snapshotKey(chat));
		chat.updatedAt = entry.updatedAt = new Date().toISOString();
		await this.#putEntry(entry);
	}

	#snapshotKey(chat: ChatEntry): string { return `snapshot:${chat.id}`; }

	/**
	 * Cache the working tree for the browser. A `work` snapshot marks a tree with uncommitted
	 * work in it, the copy a lost container is restored from (progress.ts), and only a
	 * `commit` one clears that. A `fill` answers a cache miss, so it writes only into a miss.
	 */
	async #saveSnapshot(sb: SandboxLike, entry: ProjectEntry, chat: ChatEntry, kind: 'work' | 'commit' | 'fill', revoked?: AbortSignal): Promise<boolean> {
		const key = this.#snapshotKey(chat);
		try {
			const snap = await snapshotWorkspace(this.#sourceWs(sb, entry), entry.directory);
			// The commit it was read on: a restore writes it over no later one (restorableOnto).
			const head = (await sb.exec('git rev-parse -q --verify HEAD', { cwd: this.#repoRoot(entry) })).stdout.trim();
			// A turn may have stored its work while this one was reading the tree.
			if (kind === 'fill' && (await this.ctx.storage.get(key))) return true;
			revoked?.throwIfAborted();
			await this.ctx.storage.put(key, JSON.stringify({ dir: entry.dir, generatedAt: new Date().toISOString(), work: kind === 'work', ...(head ? { head } : {}), ...snap }));
			return true;
		} catch (err) {
			revoked?.throwIfAborted();
			// The file endpoints remain available, but a stale tree in the browser needs a trace.
			console.error('snapshot.save.failed', { projectId: entry.id, chatId: chat.id }, err);
			// The work is committed, so the copy left behind must not be restored over it.
			if (kind === 'commit') await this.ctx.storage.delete(key);
			return false;
		}
	}

	/**
	 * A source build, queued behind any other build of the same vertical and any studio
	 * operation on its project (#2795) — never behind the rest of the workspace. A submitted
	 * snapshot is written to the build's sandbox before the wait, not held through it.
	 */
	async #build(slug: string, request: SourceBuildRequest, buildId: string, accepted?: { attempt: number; requeueOnWait: true; startBy: number; submitted?: { directory?: string }; login?: StudioBuilderLogin }, staged?: () => void, keepsPlace = false, planeSwitches?: string): Promise<Response> {
		/**
		 * Whether the source is a submitted snapshot rather than a pinned revision. An accepted build's
		 * is not in `request`: it is kept in storage under the build's id (kept-source.ts).
		 */
		const isSubmitted = request.snapshot !== undefined || accepted?.submitted !== undefined;
		/** Where a submitted snapshot builds from; read once staged when it streamed in unread. */
		let submittedDirectory = request.snapshot?.directory ?? accepted?.submitted?.directory;
		// The build's whole life fits inside the container's rollout grace period (#3259).
		const deadline = Date.now() + BUILD_LIFETIME_MS;
		const raw = getSandbox(this.env.BuildSandbox, `build:${buildId}`, { labels: containerLabels(this.#tenant, slug) });
		// An accepted build keeps the steps its earlier starts reached (accepted-builds.ts).
		const prior = accepted ? await this.ctx.storage.get<BuildRecord>(`${RECORD_PREFIX}${buildId}`) : undefined;
		const log = new BuildLog(buildId, slug, (record) => this.ctx.storage.put(`${RECORD_PREFIX}${buildId}`, record), undefined, prior);
		const sb = log.sandbox(sandboxLike(raw, deadline));
		let entry: ProjectEntry | undefined;
		let revision: string | undefined;
		// A waited-for build keeps its place among the accepted ones, which join the queue later than it.
		const place = accepted ? undefined : this.#accepted.arrive(slug);
		try {
			await this.#keepBuildRecord(buildId);
			if (accepted && accepted.attempt > 1) {
				// The start before this one was lost, and its container may still be up
				// with half a build in it: this start begins in a new one, under the same name.
				await log.begin(`start again after the build stopped (attempt ${accepted.attempt} of ${ACCEPTED_ATTEMPTS})`);
				await raw.destroy().catch(() => undefined);
				// A build begun before builds had a class of their own ran as `Sandbox`, under this name.
				await getSandbox(this.env.Sandbox, `build:${buildId}`).destroy().catch(() => undefined);
			}
			if (request.snapshot) {
				await log.begin('stage submitted source');
				// stage-source reads the tree from the sandbox's disk, so it goes there before the
				// queue. It is deleted from the request itself, not from a copy: an async frame holds its
				// locals across every await, so the caller's frame would keep the tree in this DO's
				// memory for the whole wait and build.
				await checkedExec(sb, 'mkdir -p /build');
				await stageSnapshot(sb, '/build/snapshot.json', request.snapshot);
				delete request.snapshot;
			} else if (accepted?.submitted !== undefined) {
				// Every start stages the kept snapshot again: a reset took the sandbox it was written to.
				await log.begin('stage submitted source');
				await checkedExec(sb, 'mkdir -p /build');
				if (!await stageKeptSource(this.ctx.storage, buildId, sb, '/build/snapshot.json')) {
					throw new SourceBuildError('the submitted source was not kept whole, so there is nothing to build');
				}
				submittedDirectory ??= await stagedDirectory(sb, '/build/snapshot.json');
			}
			// Nothing large is held from here to the release, so the next source may be read.
			staged?.();
			await log.begin('wait for the build queue');
			let waitMs = accepted ? queueWaitMs(accepted.startBy, Date.now()) : BUILD_WAIT_MS;
			if (place) {
				// An accepted build that lost a start is not in the queue until its next one, and this
				// newer build must not land before it.
				const until = Date.now() + waitMs;
				for (let since; (since = await place.inFront()) !== undefined; await new Promise((resolve) => setTimeout(resolve, BUILD_POLL_MS))) {
					if (Date.now() >= until) throw new BuildWaitExpired({ what: `a build of ${slug}`, since });
				}
				waitMs = Math.max(0, until - Date.now());
				// Nothing is awaited from here until the queue has taken the build.
				if (!keepsPlace) place.leave();
			}
			return await this.#builds.run(slug, () => this.#busy && this.#studioSlug === slug, async () => {
				// What a build's meter counts starts here: the wait above is the platform's, not the tenant's.
				let startedWork = Date.now();
				await log.begin('check out the repository');
				entry = (await this.#registry()).projects.find((p) => p.slug === slug);
				if (!entry && !isSubmitted) {
					const detail = failureDetail(log, 'this vertical has no source repository; submit source or connect GitHub first', { withOutput: false });
					await log.finish('failed', detail);
					return refuse(404, detail);
				}
				entry ??= await this.#createProject(request.name ?? slug, slug, undefined, false);
				const root = '/build/source';
				await checkedExec(sb, 'mkdir -p /build');
				await checkoutRepository(sb, await this.#access(entry, 'read', this.#tenant), root, entry.repository.branch);
				if (isSubmitted) {
					await log.begin('save the submitted source');
					await checkedExec(sb, 'node --import tsx /workspace/substrat/apps/builder/src/stage-source.ts /build/source /build/snapshot.json', TOOLCHAIN);
					await checkedExec(sb, "git -c core.hooksPath=/dev/null add -A && git -c core.hooksPath=/dev/null -c user.name=Substrat -c user.email=build@substrat.invalid commit --allow-empty -m 'Source snapshot'", root);
					if (entry.repository.kind === 'artifacts') {
						entry.directory = submittedDirectory!;
						revision = await saveRepository(sb, await this.#access(entry, 'write', this.#tenant), root, entry.repository.branch);
						entry.revision = revision;
					} else {
						// Local work on a GitHub project is durable in the project's one snapshot
						// repository, as branch builds/<buildId>, pruned to the newest few (#2952).
						const name = snapshotRepositoryName(entry.id);
						await ensureRepository(this.env.ARTIFACTS, name);
						const repo: ProjectEntry = { ...entry, repository: { kind: 'artifacts', name, remote: '', branch: 'main' } };
						const saved = await saveBuildSnapshot(sb, await this.#access(repo, 'write', this.#tenant), root, buildId);
						revision = saved.revision;
						if (saved.pruneError) console.error('source.snapshot.prune_failed', { buildId, repository: name }, saved.pruneError);
					}
				} else {
					// The request pins a commit, not a moving branch. Fetch that commit explicitly.
					await log.begin('fetch the pinned revision');
					const access = await this.#access(entry, 'read', this.#tenant);
					const { repositoryGit } = await import('./repositories.js');
					await repositoryGit(sb, access, ['fetch', access.remote, request.revision!], root);
					await checkedExec(sb, `git -c core.hooksPath=/dev/null checkout --detach ${shellQuote(request.revision!)}`, root);
					revision = await checkedExec(sb, 'git rev-parse HEAD', root);
				}
				await log.begin('prepare the build');
				await assertPnpmLockfile(sb, root);
				const directory = submittedDirectory ?? entry.directory;
				entry.dir = `${PROJECTS}/${entry.id}${entry.directory === '.' ? '' : `/${entry.directory}`}`;
				await this.#putEntry(entry);
				await this.ctx.storage.put(`build:${buildId}`, { projectId: entry.id, revision, state: 'building', startedAt: new Date().toISOString() });
				const toolchain = await checkedExec(sb, 'cat /workspace/substrat/.toolchain-id');
				const input = {
					root: directory === '.' ? root : `${root}/${directory}`,
					slug,
					request: { ...request, snapshot: undefined, revision },
					// #3466: the builder's switch, read here, since the build container gets no env of the agent's.
					...(buildsScopeFacets(this.env) ? { scopeFacets: true } : {}),
					// RFC §6.4: and the routes facet's and the platform host's, each only beside the one before it.
					...(buildsRoutesFacets(this.env) ? { routesFacets: true } : {}),
					...(buildsPlatformHost(this.env) ? { platformHost: true } : {}),
					// Where the control plane's switches and this builder's part company, for the entry check to say of an app that declares what they decide.
					...(Object.keys(switchesDisagree(this.env, planeSwitches)).length > 0 ? { platformSettings: switchesDisagree(this.env, planeSwitches) } : {}),
				};
				await sb.writeFile('/build/request.json', JSON.stringify(input));
				// #2956: what the project asked of its own checks, read before any of its code runs.
				const manifestRead = await sb.exec(`cat ${shellQuote(`${input.root}/package.json`)}`);
				const checksPlan = projectChecksPlan(manifestRead.exitCode === 0 ? manifestRead.stdout : null);
				// Source code and dependency hooks run without repository or control-plane credentials.
				await checkedExec(sb, 'chown -R substrat-build:substrat-build /build');
				const install = "cd /build/source && pnpm install --frozen-lockfile";
				const run = `cd /workspace/substrat && node --import tsx apps/builder/src/build-runner.ts /build/request.json ${RELEASE_DIR}`;
				// The one step that runs the tenant's code, and the one whose output is kept.
				await log.begin('install and build', { keepOutput: true });
				try {
					await checkedExec(sb, `su -s /bin/sh substrat-build -c ${shellQuote(`${install} && ${run}`)}`);
				} catch (failed) {
					// D-76: a release whose reviewed surface differs from its source is refused, not failed,
					// and answered with the runner's sentence alone (surface-refusal.ts).
					throw (await surfaceRefusalIn((path) => checkedExec(sb, `cat ${shellQuote(path)}`))) ?? failed;
				}
				// #2956: the project's own checks, opted into in its package.json, after the install and
				// the workspace build and before the release is collected. A failure stops the release.
				if (checksPlan.kind === 'run' && checksPlan.scripts.length > 0) {
					await log.begin("run the project's checks", { keepOutput: true });
					await checkedExec(sb, SEAL_RELEASE);
				}
				const checks = await runProjectChecks(checksPlan, { dir: input.root, deadline, exec: (command) => sb.exec(command) });
				await log.begin('collect the release');
				// The wait for the turn is the platform's too, so the meter leaves it out.
				const asked = Date.now();
				const collected = await this.#memoryTurns.take();
				startedWork += Date.now() - asked;
				const { form, dataLoss, startupHeapMB, releaseBytes } = await collectRelease(async (path) => {
					const file = await sb.readFile(path);
					return typeof file === 'string' ? file : file.content;
				}).finally(collected);
				const built = JSON.parse(form.get('origin') as string);
				const gate = built?.gate;
				// What the build resolved in the sandbox workspace it bundled from, over anything a client's origin carried. A hint, as the field says.
				const packages = built?.packages;
				const origin = entry.repository.kind === 'github' && submittedDirectory === undefined
					? { source: 'git', gitRepo: `${entry.repository.owner}/${entry.repository.repo}`, gitCommit: revision, gitRef: entry.repository.branch }
					: request.origin ?? { source: 'cli' };
				// `checks` is always the builder's own: set, or left out, over anything a client's origin carried.
				form.set('origin', JSON.stringify({ ...origin, gate, checks, packages }));
				const manifest = JSON.parse(form.get('manifest') as string);
				manifest.build = { id: buildId, projectId: entry.id, revision, toolchain };
				form.set('manifest', JSON.stringify(manifest));
				form.set('buildResult', JSON.stringify({ projectId: entry.id, revision, dataLoss, startupHeapMB, releaseBytes, usage: { buildId, ms: Date.now() - startedWork } }));
				await this.ctx.storage.put(`build:${buildId}`, { projectId: entry.id, revision, state: 'built', completedAt: new Date().toISOString() });
				if (accepted) {
					// What an accepted build hands the control plane besides the release: where it is
					// for, and what its request asked, as a deploy's caller would have sent them.
					form.set('tenant', this.#tenant);
					form.set('requestedVersion', request.version);
					form.delete('allowFork');
					if (request.allowFork) form.set('allowFork', '1');
					// Whom the app is asked about again before this is published (#4443); gone with the kept release.
					if (accepted.login) form.set(BUILDER_LOGIN_FIELD, JSON.stringify(accepted.login));
					// Its outcome is the control plane's answer, so the record stays `building` until then.
					await log.begin('hand the release to the control plane');
				} else {
					// The control plane may ask the app about it for minutes before it publishes it (#4443).
					if (keepsPlace) await place?.keep(buildId);
					await log.finish('built');
				}
				return new Response(form);
			}, waitMs);
		} catch (error) {
			// A command's failure already carries its own output; any other failure gets the tail.
			// Who held the vertical, read before any await: the studio operation may end meanwhile.
			// An accepted build has no caller to retry the refusal: the alarm queues it again, and its
			// record stays `building` meanwhile.
			if (error instanceof BuildWaitExpired && accepted?.requeueOnWait) throw error;
			// Every failure that is the build's own is a `SourceBuildError`. Anything else is a container
			// or a service that failed under it, and an accepted build is started again for it: its
			// record stays `building`, with the runtime's text on it for staff.
			if (accepted && !(error instanceof SourceBuildError)) {
				await log.lost(interruptionOf(error));
				throw error;
			}
			// Every container for builds is taken: a wait the caller retries, as for a busy vertical (#2954).
			const full = !accepted && isNoCapacity(error);
			const occupant = error instanceof BuildWaitExpired ? error.occupant ?? this.#occupant : full ? { what: 'every container for builds' } : null;
			const now = Date.now();
			const detail = errorDetail(log, error instanceof BuildWaitExpired || full ? busyDetail(occupant, now) : sourceBuildFailure(error), error);
			// The error as its own argument: nested in an object it serialises to `{}`.
			// `cause` too: Workers Logs keeps that argument's stack and drops its message.
			const cause = interruptionOf(error);
			console.error('source.build.failed', { buildId, step: log.step, cause }, error);
			await log.finish('failed', detail).catch(() => undefined);
			// The CLI retries on this sentence's first words, which stay as the queue words them.
			if (error instanceof BuildWaitExpired || full) return busyRefusal(occupant, now);
			// A try, not `.catch`: a storage write can throw before it returns a promise. Escaping
			// here would answer the caller with neither the sentence nor the build id.
			try {
				await this.ctx.storage.put(`build:${buildId}`, { projectId: entry?.id, state: 'failed', detail, completedAt: new Date().toISOString() });
			} catch (unstored) {
				console.error('source.build.unstored', { buildId, cause: interruptionOf(unstored) }, unstored);
			}
			if (error instanceof SurfaceRefused) return refuse(422, `platform build refused the release: ${detail}`);
			if (error instanceof SourceBuildError) return refuse(422, `platform build failed: ${detail}`);
			return diagnosedResponse(500, `platform build failed: ${detail}`, cause);
		} finally {
			place?.leave();
			await raw.destroy().catch(() => undefined);
		}
	}

	/**
	 * The build a waited-for request asks for, or its refusal. A method of its own so the body as it
	 * was parsed is let go when this returns, and the request answered here is the only copy.
	 */
	async #requestedBuild(req: Request): Promise<{ slug: string; request: SourceBuildRequest } | Response> {
		const { slug, request, scalars } = await req.json() as { slug: string; request: unknown; scalars?: unknown };
		// A request the contract refuses is the caller's 400, not an unexplained 500.
		const parsed = sourceBuildRequest.safeParse(request);
		if (!parsed.success) return refuse(400, `invalid build request (${invalidFields(parsed.error.issues).join(', ')})`);
		// A request the control plane streamed here comes with the scalars it judged the push by,
		// parsed from the bytes before the snapshot. They are the same bytes this parse read, so
		// a difference means the two parses disagree about what was asked: nothing is built.
		if (scalars !== undefined && streamedScalarsDiffer(scalars, parsed.data)) {
			return refuse(400, 'the build request differs from the one the control plane judged');
		}
		return { slug, request: parsed.data };
	}

	/**
	 * Hands an accepted build's kept release to the control plane, which publishes it through the
	 * deploy path's checks and admission and meters its minutes (#2951). A 2xx is the version it
	 * became, a repeat included (the control plane answers it with the version the first published);
	 * a 4xx is a refusal, recorded with the control plane's sentence. Anything else is tried again by
	 * the next alarm from the same kept release, so nothing is built twice. So is a 409
	 * that names no code, which a store hold answers; one that stays ends in the record after
	 * `ACCEPTED_DELIVERIES` tries. A 409 coded `conflict` is a refusal (`refusedForGood`).
	 */
	async #deliverAccepted(build: AcceptedBuild): Promise<DeliveryOutcome> {
		this.#tenant ||= build.tenant;
		const key = `${RECORD_PREFIX}${build.buildId}`;
		const kept = await this.ctx.storage.get<BuildRecord>(key);
		const settle = async (record: BuildRecord): Promise<'finished'> => {
			await this.#keepBuildRecord(build.buildId);
			await this.ctx.storage.put(key, record);
			await dropRelease(this.ctx.storage, build.buildId);
			return 'finished';
		};
		// A hand-over answered before a reset lost the stage's end: the record already says so.
		if (kept?.published) return settle(kept);
		const release = await keptRelease(this.ctx.storage, build.buildId);
		if (!release) return settle(handedOverRecord(kept, build, { refused: 'the built release was not kept whole, so there is nothing to publish' }));
		const path = `https://control-plane/api/verticals/${encodeURIComponent(build.slug)}/builds/${encodeURIComponent(build.buildId)}/release`;
		let response: Response;
		try {
			response = await this.env.CONTROL_PLANE_SVC.fetch(path, {
				method: 'POST',
				headers: {
					'content-type': release.contentType,
					'x-service-token': this.env.CP_SERVICE_TOKEN ?? '',
					...(build.builtForScope ? { [BUILT_FOR_SCOPE_HEADER]: build.builtForScope } : {}),
					...(build.pushedBy ? { [PUSHED_BY_HEADER]: build.pushedBy } : {}),
				},
				body: release.body,
			});
		} catch (error) {
			console.error('source.build.accepted.handover_failed', { buildId: build.buildId, delivery: build.deliveries }, error);
			return { retry: `the control plane could not be reached (${interruptionOf(error)})` };
		}
		const answer = await response.json().catch(() => null) as { id?: unknown; admission?: unknown; detail?: unknown } | null;
		const detail = typeof answer?.detail === 'string' ? answer.detail : `the control plane answered ${response.status}`;
		if (response.ok) {
			const published = publishedOf(answer);
			if (!published) return { retry: 'the control plane answered the hand-over in a shape this builder does not know' };
			return settle(handedOverRecord(kept, build, { published }));
		}
		if (refusedForGood(response.status, answer)) {
			return settle(handedOverRecord(kept, build, { refused: detail }));
		}
		console.error('source.build.accepted.handover_refused', { buildId: build.buildId, delivery: build.deliveries, status: response.status, detail });
		return { retry: detail };
	}

	/** Records an accepted build given up without an outcome of its own (accepted-builds.ts). */
	async #abandonAccepted(build: AcceptedBuild, reason: AbandonReason): Promise<void> {
		await dropRelease(this.ctx.storage, build.buildId);
		const key = `${RECORD_PREFIX}${build.buildId}`;
		const record = abandonedRecord(await this.ctx.storage.get<BuildRecord>(key), build, reason);
		console.error('source.build.accepted.abandoned', { buildId: build.buildId, reason, attempts: build.attempts });
		await this.#keepBuildRecord(build.buildId);
		await this.ctx.storage.put(key, record);
		await this.ctx.storage.put(`build:${build.buildId}`, { state: 'failed', detail: record.detail ?? record.interruption, completedAt: new Date().toISOString() });
	}

	override async alarm(): Promise<void> {
		await this.#accepted.tick();
		await this.#flushCheckRuns();
	}

	/**
	 * Sends the check runs that are due (check-runs.ts). A send that failed comes back with the
	 * alarm, no later than an accepted build's heartbeat, whether or not a build is still stored.
	 */
	async #flushCheckRuns(): Promise<void> {
		try {
			if (!(await this.#checkRuns.flush())) return;
			const next = Date.now() + ACCEPTED_HEARTBEAT_MS;
			const set = await this.ctx.storage.getAlarm();
			if (set === null || set > next) await this.ctx.storage.setAlarm(next);
		} catch (error) {
			console.error('source.build.checks.alarm_failed', { cause: interruptionOf(error) }, error);
		}
	}

	/** Adds `buildId` to the kept build records and deletes those that fall out (build-log.ts). */
	async #keepBuildRecord(buildId: string): Promise<void> {
		const { index, dropped } = retained((await this.ctx.storage.get<string[]>(RECORD_INDEX)) ?? [], buildId);
		await this.ctx.storage.put(RECORD_INDEX, index);
		if (dropped.length) await this.ctx.storage.delete(dropped.map((id) => `${RECORD_PREFIX}${id}`));
	}

	async #cachedSnapshot(chat: ChatEntry): Promise<Response | null> {
		const value = await this.ctx.storage.get<string>(this.#snapshotKey(chat));
		return value ? new Response(value, { headers: { 'content-type': 'application/json' } }) : null;
	}

	#sourceWs(sb: SandboxLike, entry: ProjectEntry): Workspace {
		return new ContainerWorkspace({ sandbox: sb, root: this.#repoRoot(entry), id: `source:${entry.id}`, toolchainRoot: TOOLCHAIN });
	}

	#projectWs(sb: SandboxLike, dir: string): Workspace {
		return new ContainerWorkspace({ sandbox: sb, root: `${REPO}/${dir}`, id: `container:${dir}`, toolchainRoot: TOOLCHAIN });
	}

	/** Skills come from the image — the builder-distilled set that phase.ts's
	 * SKILL_MANIFEST names (see skills.ts for why not the repo's SKILL.md files). */
	async #loadSkills(root: Workspace, revoked?: AbortSignal): Promise<Map<string, string>> {
		if (this.#skills) return this.#skills;
		const skills = new Map<string, string>();
		for (const { file } of SKILL_MANIFEST) {
			try {
				skills.set(file, await root.readFile(file));
			} catch {
				revoked?.throwIfAborted();
				/* image without skills: the generator runs dumber, never blind */
			}
		}
		this.#skills = skills;
		return skills;
	}

	async #generator(spec: string, skills: string[], phase: BuildPhase): Promise<VerticalGenerator> {
		const resolved = resolveModelHosted(this.env, spec);
		const provider = spec.includes(':') ? (spec.split(':')[0] as string) : 'anthropic';
		return new AiSdkGenerator({
			model: resolved.model,
			label: resolved.label,
			maxSteps: stepCeilingFor(phase),
			// The spend bound the step ceiling is not (phase.ts PASS_TOKEN_BUDGET), which the
			// scaffold's longer ceiling makes owed here as much as in the evals.
			maxTokens: PASS_TOKEN_BUDGET,
			skills,
			// The incident behind this: an exhausted qwen weekly quota rendered as
			// "API key is invalid" in the chat pane. Name the real class, keep the
			// provider's message (it carries the reset time), say what to do next.
			explainError: (err) => explainProviderFailure(provider, err, 'hosted'),
			// Format-per-model (H1): frontier providers get search/replace edits,
			// weak/unknown models keep whole-file writes (model-pairs.ts).
			editTool: editToolFor(spec),
			// Sampling defaults per provider (H4): qwen wants 0.55, not SDK default.
			...samplingFor(spec),
			// The ladder is mechanical, not a prompt hope (phase.ts explains the
			// dead-end this prevents). Spec phases write only spec/**; build phases
			// may write anything EXCEPT the model — that mirror is the direction
			// rule, and it is what stops a failing build redrawing the contract.
			denyWrite:
				phase === 'interview'
					? interviewWriteGuard
					: phase === 'model'
						? modelWriteGuard
						: phase === 'scenario'
							? scenarioWriteGuard
							: buildWriteGuard,
		});
	}

	// ── the turn (the local server's handleTurn, ported) ──────────────────────

	async #turn(req: Request): Promise<Response> {
		if (this.#busy) return this.#refuseBusy();
		const { message, place: sentPlace } = (await req.json().catch(() => ({}))) as { message?: string; place?: StudioPlace };
		if (!message?.trim()) return refuse(400, 'message required');
		// D-94: what a scope's own builder builds for, from the worker's path for such a person alone.
		const place = req.headers.get(BUILT_FOR_SCOPE_HEADER) ? sentPlace : undefined;

		const { entry, chat } = await this.#current();
		const state = await this.#state(chat.id);
		const modelSpec =
			((await this.ctx.storage.get('modelSpec')) as string | undefined) ?? 'anthropic:claude-opus-5';

		const revoked = new AbortController();
		const sb = turnSandbox(this.#sandbox(entry), revoked.signal);
		const pair = { sb };
		const step = <T>(operation: () => Promise<T>) => turnStep(revoked.signal, operation);
		// Validate the provider config EARLY so a missing secret is a 422, not a
		// mid-stream error. The generator itself is built inside run(), AFTER the
		// Repository checkout — phase detection reads the workspace, and a slept
		// container's disk is empty until restore (detecting before it loaded
		// interview skills for mature projects).
		try {
			// Auto specs validate via their strong member (same provider/credential).
			resolveModelHosted(this.env, resolveAutoSpec(modelSpec, 'iterate'));
		} catch (err) {
			return problemResponse(providerRefusal(err));
		}

		const building = this.#claimStudio(entry);
		if (building) return building;
		this.#occupy(`an agent turn in project "${entry.name}"`);
		this.#abort = new AbortController();
		const signal = this.#abort.signal;
		state.turnNo += 1;
		await this.#markMadeHere(entry);
		const actor = req.headers.get('x-substrat-actor');
		// #4379: who typed it, as the record and this agent's history keep it, so erasing them reaches both.
		const sender = actor ? await studioSenderOf(actor) : null;
		if (sender) await this.#noteForErasure();
		if (chat.titleSource === 'auto' && state.history.length === 0) {
			chat.title = titleFrom(message);
			if (sender) chat.titleSender = sender;
			else delete chat.titleSender;
		}
		// The turn's identity for metering: the dedupe key that makes a replayed
		// usage report record nothing (#646).
		const turnId = ulid();
		const turnStartedAt = Date.now();
		// The conversation record (record.ts), opened first thing in run(). Every
		// event the browser is sent is also written there, so a turn nobody
		// watched — or one that failed — can still be read back.
		let record: TurnRecord | null = null;
		let outcome: TurnOutcome = { kind: 'done' };

		const { readable, writable } = new TransformStream<Uint8Array>();
		const writer = writable.getWriter();
		const running = this.#abort;
		const stopWatching = req.headers.has(BUILT_FOR_SCOPE_HEADER) || req.headers.get('x-substrat-studio-staff') === '1'
			? undefined
			: watchTurnStream(this.env, this.#tenant, actor ?? '', running, writer, revoked);
		const checkpoint = async () => {
			await stopWatching?.checkNow();
			revoked.signal.throwIfAborted();
		};
		// Revocation closes the stream immediately. Let local preparation
		// finish switching and restoring the tree before stopping the turn.
		const prepare = async () => {
			await checkpoint();
			try {
				// The turn writes its history back at the end, so it keeps the notice in its own copy too.
				return await this.#restoreProject(this.#sandboxPair(entry), entry, chat, (text) => {
					if (state.history.at(-1)?.text !== text) state.history.push({ role: 'assistant', text });
					record?.note('work-set-aside', text);
					emit({ type: 'error', message: text, fatal: false });
				});
			} finally {
				await checkpoint();
			}
		};
		const enc = new TextEncoder();
		const emit = (e: BuildEvent): void => {
			record?.event(e);
			void writer.write(enc.encode(`${JSON.stringify(e)}\n`)).catch(() => undefined);
		};
		// Same transport heartbeat as the local server: bytes prove liveness.
		const heartbeat = setInterval(() => {
			void writer.write(enc.encode('\n')).catch(() => undefined);
		}, 10_000);

		const run = async (): Promise<void> => {
			try {
				record = await TurnRecord.open(this.env, {
					threadId: ((await this.ctx.storage.get(`record:${chat.id}`)) as string | undefined) ?? null,
					title: `${entry.name} · ${chat.title}`,
					projectId: entry.id,
					// The worker forwards the team on every request; were it ever missing, the
					// summary is refused (and logged) rather than filed under a team nobody has.
					tenantId: this.#tenant,
					turnId,
					unfinishedTurnId: (await this.ctx.storage.get(`record-turn:${chat.id}`)) as string | undefined,
					unfinishedFirstSeq: (await this.ctx.storage.get(`record-turn-seq:${chat.id}`)) as number | undefined,
					message,
					actor,
					model: modelSpec,
				});
				revoked.signal.throwIfAborted();
				if (record) {
					await this.ctx.storage.put(`record:${chat.id}`, record.threadId);
					// Cleared when the turn reaches rest; still set means it never did.
					revoked.signal.throwIfAborted();
					await this.ctx.storage.put(`record-turn:${chat.id}`, turnId);
					// Where its events begin, so the turn after a lost one can say where it was.
					revoked.signal.throwIfAborted();
					await this.ctx.storage.put(`record-turn-seq:${chat.id}`, record.firstSeq);
				}
				// A slept container reopens the chat's branch.
				// A turn that died before committing left its work in the snapshot.
				const carried = await prepare();
				if (carried) record?.note('work-recovered', `${carried} files restored from the last snapshot`, { files: carried });
				if (entry.directory === '.') {
					const head = await sb.exec('git rev-parse HEAD', { cwd: this.#repoRoot(entry) });
					revoked.signal.throwIfAborted();
					if (head.exitCode !== 0) await checkedExec(sb, "git -c core.hooksPath=/dev/null -c user.name=Substrat -c user.email=builder@substrat.invalid commit --allow-empty -m 'Project created'", this.#repoRoot(entry));
				}
				const projectWs = this.#projectWs(sb, entry.dir);
				// Post-restore on purpose — the phase is a workspace fact, and the
				// workspace only exists now. Emitted so the UI stepper shows real state.
				const phase = await step(() => detectPhase(projectWs));
				emit({ type: 'phase', phase });
				// The project files a build starts from, laid down and installed before its first scaffold
				// pass, as the evals do, so the scaffold skill can say they are here. A fresh studio project
				// only: one with a package.json is left alone, and a failed install is the install gate's.
				if (phase === 'scaffold' && entry.directory === '.') {
					const references = openReferences((dir, id) => new ContainerWorkspace({ sandbox: sb, root: `${TOOLCHAIN}/${dir}`, id }));
					const laid = await step(() => layProject(projectWs, references)).catch((err: unknown) => {
						revoked.signal.throwIfAborted();
						// The cause to the server log, as every other failure here: problem.ts is the one door.
						console.error('builder.lay-project.failed', { project: entry.id }, err);
						record?.note('project-lay-failed', 'the project files were not laid down; the install gate runs next');
						return false;
					});
					revoked.signal.throwIfAborted();
					if (laid) {
						record?.note('project-laid', 'project files, app shell and install');
						emit({ type: 'workspace-updated' });
					}
				}
				const allSkills = await step(() => this.#loadSkills(new ContainerWorkspace({ sandbox: sb, root: TOOLCHAIN, id: 'toolchain' }), revoked.signal));
				// `<provider>:auto` becomes concrete per phase (model-pairs.ts) —
				// fast for interview, strong for build turns.
				const resolvedSpec = resolveAutoSpec(modelSpec, phase);
				const phaseSkills = skillsForPhase(allSkills, phase);
				const generator = await step(() => this.#generator(resolvedSpec, phaseSkills, phase));
				const toolchain = await step(() => sb.exec('cat /workspace/substrat/.toolchain-id').catch(() => null));
				record?.context({
					model: resolvedSpec,
					skills: await digestOf(phaseSkills.join('\n')),
					toolchain: toolchain?.exitCode === 0 ? toolchain.stdout.trim() : null,
				});
				const concept = `${place ? `${placeContext(place)}\n\n` : ''}${await step(() => buildContext(projectWs, phase))}\n\nHosted project identity: ${entry.slug}. Keep package.json substrat.slug pinned to ${entry.slug.split('/').pop()} and substrat.tenant pinned to ${this.#tenantSlug || this.#tenant}; these identify the same project when exported and pushed with the CLI. A display-name change does not change this identity.`;

				// Same shape as the local server's handleTurn: pass → checks → capped
				// repair loop (H5; the policy constants live in gates.ts so the hosts
				// cannot drift). Repair prompts are recorded verbatim as user turns.
				const transcript: HistoryEntry[] = [];

				let lastSnapshot = Date.now();
				/** The tree as it stands, where the browser reads it and a lost container restores from. */
				const shareWork = async (): Promise<void> => {
					lastSnapshot = Date.now();
					if (await step(() => this.#saveSnapshot(sb, entry, chat, 'work', revoked.signal))) emit({ type: 'workspace-updated' });
				};

				const runPass = async (text: string, carriedReport?: string): Promise<boolean> => {
					revoked.signal.throwIfAborted();
					let assistant = '';
					let truncated = false;
					// A continuation opens here too, and its container may not be the last pass's.
					const recovered = (await this.#hasRepository(pair, entry)) ? 0 : await prepare();
					if (recovered) {
						record?.note('work-recovered', `${recovered} files restored from the last snapshot`, { files: recovered });
						emit({ type: 'workspace-updated' });
					}
					const passStarted = Date.now();
					// The turn loop's own prompts — a continuation, a repair — are not
					// the user's words, so the record keeps them as the studio's.
					if (text !== message) {
						record?.note(carriedReport ? 'repair-prompt' : 'continuation-prompt', text.split('\n')[0] ?? '', { text });
					}
					const brief = await step(() => workspaceBrief(this.#sourceWs(sb, entry), entry.directory).catch(() => undefined));
					revoked.signal.throwIfAborted();
					for await (const event of generator.run({
						workspace: projectWs,
						references: openReferences((dir, id) => new ContainerWorkspace({ sandbox: sb, root: `${TOOLCHAIN}/${dir}`, id })),
						checkModel: () => checkModel(this.#sourceWs(sb, entry), entry.directory),
						verticalDir: '.',
						concept,
						message: text,
						workspaceBrief: brief,
						...(carriedReport ? { gateReport: carriedReport } : {}),
						// Text-only history is lean by design; cap it so decade-long
						// sessions do not grow the per-step bill without bound.
						history: plainHistory([...state.history.slice(-24), ...transcript]),
						signal,
					})) {
						if (event.type === 'usage') {
							// Best-effort by design: the turn's product is the commit, and
							// the meter must never take it down. waitUntil, not await — the
							// record rides out past the stream close if it must.
							this.ctx.waitUntil(
								reportTurnUsage(this.env, {
									tenantId: this.#tenant,
									projectId: entry.id,
									turnId,
									model: modelSpec,
									inputTokens: event.inputTokens,
									outputTokens: event.outputTokens,
									...(event.cachedInputTokens != null
										? { cachedInputTokens: event.cachedInputTokens }
										: {}),
									...(event.cacheWriteTokens != null
										? { cacheWriteTokens: event.cacheWriteTokens }
										: {}),
									// The per-step split — required for tier-correct pricing
									// (pricing.ts: tier selection is per request, not per turn).
									...(event.stepUsage ? { stepUsage: event.stepUsage } : {}),
									elapsedMs: Date.now() - turnStartedAt,
								}),
							);
						}
						// Drain already billed usage even if revocation interrupted a
						// snapshot or a project update while handling an earlier event.
						if (revoked.signal.aborted) continue;
						try {
							if (event.type === 'project-named' && entry.nameSource !== 'user') {
								entry.name = event.name;
								entry.nameSource = 'ai';
								entry.updatedAt = new Date().toISOString();
								await this.#putEntry(entry, revoked.signal);
							}
							if (event.type === 'file-written' && snapshotDue(lastSnapshot, Date.now())) await shareWork();
						} catch (error) {
							if (revoked.signal.aborted) continue;
							throw error;
						}
						if (revoked.signal.aborted) continue;
						emit(event);
						if (event.type === 'truncated') truncated = true;
						if (event.type === 'assistant-text') assistant += event.text;
						// Questions asked and step-ceiling cuts survive into durable
						// history — the model's next turn must know both.
						const marker = historyMarker(event);
						if (marker) assistant += `${assistant ? '\n\n' : ''}${marker}`;
					}
					revoked.signal.throwIfAborted();
					// The person's message names its sender; a continuation or repair prompt is the studio's.
					transcript.push(text === message ? { role: 'user', text, ...(sender ? { sender } : {}) } : { role: 'user', text, studio: true });
					if (assistant) transcript.push({ role: 'assistant', text: assistant });
					record?.pass(Date.now() - passStarted);
					await shareWork();
					return truncated;
				};

				const runChecks = async (label: string): Promise<TurnResult> => {
					revoked.signal.throwIfAborted();
					const turn = await runTurn(this.#sourceWs(sb, entry), {
						verticalDir: entry.directory,
						message: label,
						gates: standaloneGates(entry.directory),
						onGateResult: (result) => emit({ type: 'check', result }),
						// #3466: where the studio's default is on (and the builder may build one), a new app's scopes start in facets.
						...(studioDeclaresSupervisedScopes(this.env)
							? { entry: { supervisedScopes: true, slug: entry.slug.slice(entry.slug.lastIndexOf('/') + 1) } }
							: {}),
					});
					revoked.signal.throwIfAborted();
					// A failed model emit leaves the PREVIOUS model.json in the tree, so the
					// Model tab would go on showing it as current with nothing saying so.
					const stale = modelEmitWarning(turn.model);
					if (stale) emit({ type: 'error', message: stale, fatal: false });
					emit({ type: 'gates', run: turn.gates });
					if (turn.commit) {
						emit({ type: 'commit', sha: turn.commit, summary: `${turn.changedFiles.length} files` });
						// Until the push lands, the stored work is the turn's last mid-turn read, older
						// than this commit. Replaced by the committed tree first, so a push that is
						// refused or never made leaves a copy no older than the commit (#4693).
						await step(() => this.#saveSnapshot(sb, entry, chat, 'work', revoked.signal));
						// The commit is durable once pushed to the authoritative repository.
						await this.#saveSource(pair, entry, chat, revoked.signal);
						revoked.signal.throwIfAborted();
						// The SPA's container-free read path — refresh it while the
						// container is provably awake and at the commit it just made.
						await step(() => this.#saveSnapshot(sb, entry, chat, 'commit', revoked.signal));
					}
					return turn;
				};

				// pass → continuations → checks → capped repair, abort-guarded between
				// passes — the one shared loop (builder-workspace turn-loop.ts, #974).
				// A stopped turn used to keep burning continuations here (#676 guarded
				// only the local server's copy).
				const loop = await runTurnLoop(
					{ message, turnNo: state.turnNo, lastGateReport: state.lastGateReport },
					{ runPass, runChecks, signal },
				);

				// Whatever survived the loop is the report the NEXT turn opens with —
				// deleted the moment the tree goes green.
				if (loop.lastGateReport) state.lastGateReport = loop.lastGateReport;
				else delete state.lastGateReport;

				const after = await step(() => detectPhase(projectWs));
				if (after !== phase) emit({ type: 'phase', phase: after });
				await this.ctx.storage.put(`phase:${chat.id}`, after);

				revoked.signal.throwIfAborted();
				state.history.push(...transcript);
				if (signal.aborted) outcome = { kind: 'stopped' };
			} catch (err) {
				if (revoked.signal.aborted) {
					outcome = { kind: 'stopped' };
					return;
				}
				// The record takes the message from this fatal event (record.ts).
				outcome = { kind: 'error' };
				emit({ type: 'error', message: turnFailure(err), fatal: true });
			} finally {
				clearInterval(heartbeat);
				try {
					if (!revoked.signal.aborted) {
						await this.ctx.storage.put(`state:${chat.id}`, state);
						chat.updatedAt = entry.updatedAt = new Date().toISOString();
						await this.#putEntry(entry, revoked.signal);
					}
				} catch (error) {
					if (!revoked.signal.aborted) throw error;
				} finally {
					stopWatching?.();
					if (revoked.signal.aborted) outcome = { kind: 'stopped' };
					if (record) {
						await record.finish(outcome);
						await this.ctx.storage.delete(`record-turn:${chat.id}`);
						await this.ctx.storage.delete(`record-turn-seq:${chat.id}`);
					}
					this.#releaseStudio();
					this.#abort = null;
					await writer.close().catch(() => undefined);
				}
			}
		};
		// waitUntil: the turn must survive the client dropping the stream —
		// the same "server keeps running and commits" promise the local server makes.
		this.ctx.waitUntil(run());

		return new Response(readable, {
			headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache' },
		});
	}

	// ── routes ────────────────────────────────────────────────────────────────

	override async fetch(req: Request): Promise<Response> {
		return orUnhandled(() => this.#route(req));
	}

	async #route(req: Request): Promise<Response> {
		if (req.method !== 'POST' || !['/internal/build', '/internal/builds'].includes(new URL(req.url).pathname)) return this.#answer(req);
		// A build that ran beside the deletion of the workspace would put back what was deleted.
		return await this.#removal.build(() => this.#answer(req)) ?? refuse(409, 'the workspace this build is for is being deleted');
	}

	async #answer(req: Request): Promise<Response> {
		this.#tenant = req.headers.get('x-substrat-tenant') ?? '';
		this.#tenantSlug = req.headers.get('x-substrat-tenant-slug') ?? '';
		if (!this.#tenant) return refuse(400, 'tenant context is required');
		const url = new URL(req.url);
		// D-94: the studio's sign-in at the issuer a scope of this tenant signs in at, held here, one
		// object per tenant, so one ask at a time ends the secret before it (tenant-sign-in.ts). The
		// worker's own calls only.
		if (url.pathname === '/internal/studio-sign-in') {
			const tenant = tenantIdSchema.safeParse(this.#tenant);
			if (!tenant.success) return refuse(400, 'tenant context is required');
			if (req.method === 'GET') {
				const scope = scopeIdSchema.safeParse(url.searchParams.get('scope'));
				if (!scope.success) return refuse(400, 'scope is required');
				return json(200, await this.#heldSignIns.held(scope.data, () => studioPlaneClient(this.env).studioSignIn(tenant.data, scope.data)));
			}
			if (req.method === 'POST') {
				const { issuer, clientSecret } = await req.json() as { issuer?: unknown; clientSecret?: unknown };
				if (typeof issuer === 'string' && typeof clientSecret === 'string') await this.#heldSignIns.refused(issuer, clientSecret);
				return new Response(null, { status: 204 });
			}
		}
		// D-94: whether a person signed in at a scope's issuer may build for that scope, the app's answer
		// to `@substrat/studio.builder@1`, kept here at most the contract's 300 seconds (tenant-sign-in.ts).
		// A failed ask is a 503 and lets nobody in. The worker's own calls only, with a verified person.
		if (url.pathname === '/internal/studio-builder' && req.method === 'POST') {
			const tenant = tenantIdSchema.safeParse(this.#tenant);
			if (!tenant.success) return refuse(400, 'tenant context is required');
			const body = await req.json().catch(() => null) as { scopeId?: unknown; issuer?: unknown; sub?: unknown; verifiedEmail?: unknown } | null;
			const scope = scopeIdSchema.safeParse(body?.scopeId);
			const { issuer, sub, verifiedEmail } = body ?? {};
			if (!scope.success || typeof issuer !== 'string' || typeof sub !== 'string' || (verifiedEmail !== null && typeof verifiedEmail !== 'string')) {
				return refuse(400, 'scopeId, issuer, sub and verifiedEmail are required');
			}
			const login = { scopeId: scope.data, issuer, sub, verifiedEmail };
			try {
				return json(200, await this.#builderAnswers.answer(login, () => studioPlaneClient(this.env).studioBuilder(tenant.data, login)));
			} catch (e) {
				console.warn(JSON.stringify({ msg: 'studio.builder.unanswered', tenant: tenant.data, scope: scope.data, reason: reasonOf(e) }));
				return refuse(503, 'the app could not say whether you may build here; nobody is let in until it does');
			}
		}
		// The dry run of the removal below (#4379): what it would take, read and nothing else.
		if (url.pathname === '/internal/workspace/contents' && req.method === 'GET') {
			const accepted = await this.#accepted.first();
			const running = this.#occupant
				?? (accepted ? { what: `a build of ${accepted.slug}`, since: accepted.acceptedAt } : this.#removal.building ? { what: 'a build' } : null);
			return json(200, { projects: workspaceContents((await this.#registry()).projects), running: running ? { what: running.what } : null });
		}
		// D-94: the scope this workspace was for is reaped. Refused while anything runs in it, so a turn
		// or a build cannot write back what was just deleted; the reap is retried. A GET asks only
		// whether anything does, before the reap has touched the scope's data. The worker addresses a
		// scope's workspace, and a tenant's own once the control plane says the tenant is reaped (#4379,
		// tenant-workspace.ts).
		if (url.pathname === '/internal/workspace' && (req.method === 'GET' || req.method === 'DELETE')) {
			// Asked first: nothing below waits before the workspace is claimed.
			const accepted = await this.#accepted.first();
			const running = this.#occupant
				?? (accepted ? { what: `a build of ${accepted.slug}`, since: accepted.acceptedAt } : this.#removal.building ? { what: 'a build' } : null);
			if (running) return busyRefusal(running, Date.now());
			if (req.method === 'GET') return new Response(null, { status: 204 });
			const removed = await this.#removal.remove(async () => {
				this.#occupy('removing this workspace');
				try {
					await deleteWorkspace((await this.#registry()).projects, this.#projectHold(), this.ctx.storage);
				} finally { this.#releaseStudio(); }
			});
			return removed ? new Response(null, { status: 204 }) : busyRefusal({ what: 'a build' }, Date.now());
		}
		if (url.pathname === '/internal/build' && req.method === 'POST') {
			const buildId = buildIdFrom(req.headers.get(BUILD_ID_HEADER));
			return orBuildFailure(buildId, async () => {
				// The body stays unread until it is this build's turn, so a tenant's overlapping pushes
				// are never all in memory at once. The turn ends once the source is on the sandbox.
				const staged = await this.#memoryTurns.take();
				try {
					const build = await this.#requestedBuild(req);
					if (build instanceof Response) return build;
					// One count of the team's running builds serves both routes (#2954): past it the caller is
					// told what the CLI already retries on, not failed.
					const slot = this.#accepted.claimSlot(buildId);
					if (!slot) return busyRefusal({ what: `${this.#accepted.tenantLimit} builds of this team` }, Date.now());
					try {
						return await this.#build(build.slug, build.request, buildId, undefined, staged, req.headers.has(KEEPS_PLACE_HEADER), req.headers.get(PLATFORM_SWITCHES_HEADER) ?? undefined);
					} finally {
						slot();
					}
				} finally {
					staged();
				}
			});
		}
		// A build accepted without a waiting client (#2951): answered with its id once it is stored,
		// then run from the alarm through to an outcome on its record (accepted-builds.ts).
		if (url.pathname === '/internal/builds' && req.method === 'POST') {
			const buildId = buildIdFrom(req.headers.get(BUILD_ID_HEADER));
			let build: { slug: string; request: SourceBuildRequest; login?: StudioBuilderLogin };
			let streamed: AsyncIterable<string> | undefined;
			if (req.headers.get('content-type') === SOURCE_STREAM_TYPE) {
				// A snapshot of any size the contract allows, kept as it arrives and never parsed here.
				try {
					const source = await readStreamedSource(req.body);
					build = { slug: source.slug, request: source.scalars, login: source.login };
					streamed = source.snapshot;
				} catch (error) {
					if (error instanceof StreamedSourceRefused) return refuse(400, sourceBuildFailure(error));
					return acceptInterrupted(500, buildId, error);
				}
			} else {
				const { slug, request, login: pushedAs } = await req.json() as { slug: string; request: unknown; login?: unknown };
				const parsed = sourceBuildRequest.safeParse(request);
				const login = studioBuilderLogin.optional().safeParse(pushedAs);
				if (!login.success) return refuse(400, 'the build names its login in a shape this builder does not know');
				if (!parsed.success) return refuse(400, `invalid build request (${invalidFields(parsed.error.issues).join(', ')})`);
				build = { slug, request: parsed.data, login: login.data };
			}
			const { slug } = build;
			try {
				// A submitted snapshot is kept before the build is stored, so the answer below means the
				// tree is durable here: no start, a restart after a reset included, needs the caller again.
				try {
					const builtForScope = req.headers.get(BUILT_FOR_SCOPE_HEADER) ?? undefined;
					const pushedBy = req.headers.get(PUSHED_BY_HEADER) ?? undefined;
					const planeSwitches = req.headers.get(PLATFORM_SWITCHES_HEADER) ?? undefined;
					const fresh = await this.#accepted.accept({ buildId, tenant: this.#tenant, ...(builtForScope ? { builtForScope } : {}), ...(pushedBy ? { pushedBy } : {}), ...(planeSwitches !== undefined ? { planeSwitches } : {}), ...build }, streamed);
					// D-66: an id is accepted once, and a repeat is answered with the build it became.
					if (!fresh) return json(202, { buildId });
				} catch (error) {
					if (error instanceof StreamedSourceRefused) return refuse(400, sourceBuildFailure(error));
					if (error instanceof SourceNotKept) return refuse(413, sourceBuildFailure(error));
					throw error;
				}
				// No event reaches this object between the writes above and these, so the alarm the
				// acceptance set finds the record in place.
				await this.#keepBuildRecord(buildId);
				const record: BuildRecord = { buildId, slug, outcome: 'building', steps: [{ step: 'accepted', startedAt: new Date().toISOString(), commands: [] }] };
				await this.ctx.storage.put(`${RECORD_PREFIX}${buildId}`, record);
			} catch (error) {
				// A write that threw: the runtime's text goes to staff beside the sentence (#2931).
				return acceptInterrupted(500, buildId, error);
			}
			return json(202, { buildId });
		}
		// The control plane published a build that keeps its place, or ended it (#4443).
		if (url.pathname === '/internal/build-over' && req.method === 'POST') {
			const { buildId } = await req.json() as { buildId?: unknown };
			if (typeof buildId !== 'string' || !isBuildId(buildId)) return refuse(400, 'invalid build id');
			await this.#accepted.over(buildId);
			return new Response(null, { status: 204 });
		}
		// The worker's own call, on a new stub, after the one running the build threw: no route
		// outside this object reaches it.
		if (url.pathname === '/internal/build-interrupted' && req.method === 'POST') {
			const { buildId, interruption } = await req.json() as { buildId: string; interruption: string };
			const key = `${RECORD_PREFIX}${buildId}`;
			const record = interruptedRecord(await this.ctx.storage.get<BuildRecord>(key), buildId, interruption);
			if (record) {
				await this.#keepBuildRecord(buildId);
				await this.ctx.storage.put(key, record);
			}
			return new Response(null, { status: 204 });
		}
		// #3316: the Sandbox objects this team's containers ran as, so the control plane can charge
		// container usage Cloudflare recorded before sandboxes carried a tenant label (a container
		// instance is its Sandbox object). Ids and project slugs only; a build older than the kept
		// records (`RECORDS_KEPT`) is not named, and its usage stays the platform's.
		if (url.pathname === '/internal/sandbox-objects' && req.method === 'GET') {
			const reg = await this.#registry();
			const builds = (await this.ctx.storage.get<string[]>(RECORD_INDEX)) ?? [];
			const objectOf = (name: string, namespace = this.env.Sandbox) => namespace.idFromName(name).toString();
			return json(200, {
				objects: [
					...reg.projects.map((p) => ({ objectId: objectOf(`source-project:${p.id}`), app: p.slug })),
					// A build ran as `Sandbox` before it had a class of its own (#2954): both objects are named.
					...builds.flatMap((b) => [
						{ objectId: objectOf(`build:${b}`, this.env.BuildSandbox), app: null },
						{ objectId: objectOf(`build:${b}`), app: null },
					]),
				],
			});
		}
		if (url.pathname === '/internal/changes' && req.method === 'GET') {
			const slug = url.searchParams.get('slug');
			if (!slug) return refuse(400, 'slug is required');
			return json(200, openChanges((await this.#registry()).projects, slug));
		}
		// #4379: count, or erase, one sender's words in this agent's chats — their history entries and
		// the automatic titles cut from their messages. The worker's erasure pass only (sender-erasure.ts).
		if (url.pathname === '/internal/sender-erasure' && req.method === 'POST') return this.#senderErasure(req);
		// #4379: whether this agent still lists a project its removal marked. The retention purge asks
		// first, so a removal that stopped before the entry went never purges a project still in use.
		if (url.pathname === '/internal/project-listed' && req.method === 'GET') {
			const id = url.searchParams.get('id');
			return json(200, { listed: (await this.#registry()).projects.some((p) => p.id === id) });
		}
		// A vertical's project repository (#2953): read, or named by the dashboard's CI setup.
		if (url.pathname === '/internal/project-repository' && req.method === 'GET' && url.searchParams.get('list') === '1') {
			const { projects } = await this.#registry();
			return json(200, projects.map((p) => ({ slug: p.slug, status: repositoryStatus(p) })));
		}
		if (url.pathname === '/internal/project-repository') return this.#projectRepository(req, url);
		const buildRead = req.method === 'GET' ? /^\/internal\/builds\/([^/]+)$/.exec(url.pathname) : null;
		if (buildRead) {
			const record = await this.ctx.storage.get<BuildRecord>(`${RECORD_PREFIX}${buildRead[1]}`);
			return record ? Response.json(record) : refuse(404, 'no such build');
		}
		const route = `${req.method} ${url.pathname}`;

		switch (route) {
			case 'GET /api/project-source': {
				if (this.#busy) return this.#refuseBusy();
				// Claimed before the registry read, so nothing slips in; named once the project is known.
				this.#occupy('another operation');
				try {
					const { entry, chat } = await this.#current();
					this.#occupant!.what = sourcePurpose(url.searchParams.get('for'), entry.name);
					const building = this.#claimStudio(entry);
					if (building) return building;
					// Resolve the remote before pinning a release, including a newly connected
					// GitHub project that has not had a studio turn yet. A preview runs the chat's
					// commit; a release builds the base's, which only a merge moves.
					const pair = this.#sandboxPair(entry);
					await this.#restoreProject(pair, entry, chat);
					const baseRevision = await remoteTip(pair.sb, await this.#access(entry, 'read', this.#tenant), this.#repoRoot(entry), entry.repository.branch);
					return json(200, { ...entry, revision: chat.revision, baseRevision });
				} finally { this.#releaseStudio(); }
			}
			case 'GET /api/session': {
				const { entry, chat } = await this.#current();
				const state = await this.#state(chat.id);
				const modelSpec =
					((await this.ctx.storage.get('modelSpec')) as string | undefined) ??
					'anthropic:claude-opus-5';
				let modelError: string | null = null;
				let endpoint: string | undefined;
				try {
					endpoint = resolveModelHosted(this.env, modelSpec).endpoint;
				} catch (err) {
					modelError = providerMessage(err);
				}
				return json(200, {
					root: REPO,
					vertical: entry.dir,
					project: { id: entry.id, name: entry.name, nameSource: entry.nameSource },
					chat: { id: chat.id, title: chat.title, branch: chat.branch },
					base: entry.repository.branch,
					repoMode: entry.directory === '.' ? 'project' : 'scoped',
					sourceProjects: true,
					// Last phase persisted by a turn. Truthful without booting the
					// container: only turns mutate the workspace, so the value can't
					// be stale — null just means "no turn yet" (UI hides the stepper).
					phase: ((await this.ctx.storage.get(`phase:${chat.id}`)) as string | undefined) ?? null,
					modelSpec,
					endpoint,
					endpointSource: endpoint ? 'worker secret' : undefined,
					modelError,
					envFiles: [],
					busy: this.#busy,
					turns: state.turnNo,
					foreign: [],
					mode: 'hosted — execution in the sandbox container; source in GitHub or Artifacts (D-66)',
				});
			}
			case 'GET /api/record': {
				// The current chat's conversation record, a page after `?after=<seq>`.
				// Only a thread this team's own project names is ever read.
				const { chat } = await this.#current();
				const threadId = (await this.ctx.storage.get(`record:${chat.id}`)) as string | undefined;
				if (!threadId) return json(200, { threadId: null, events: [], lastSeq: 0 });
				const after = Number(url.searchParams.get('after') ?? '0');
				if (!Number.isInteger(after) || after < 0) return refuse(400, 'after must be a non-negative integer');
				return json(200, { threadId, ...(await readRecord(this.env, threadId, after)) });
			}
			case 'POST /api/turn':
				return this.#turn(req);
			case 'POST /api/abort':
				// Stops the MODEL, not the turn: the running pass ends, the repair
				// loop stops, but gates + commit still run so the work done so far
				// lands in its source repository (same contract as the local server).
				this.#abort?.abort();
				return json(200, { ok: true });
			case 'POST /api/gates': {
				const { entry, chat } = await this.#current();
				const pair = this.#sandboxPair(entry);
				await this.#restoreProject(pair, entry, chat);
				// Source checkout already established the repository boundary.
				return json(200, await runGates(this.#sourceWs(pair.sb, entry), entry.directory, standaloneGates(entry.directory)));
			}
			case 'GET /api/snapshot': {
				// The whole working tree in ONE response, served from the editor cache — the sandbox
				// container stays asleep. Miss (legacy project, or none committed since
				// this landed) → build once from the container and cache it; a project
				// with no repo at all is an honest 404 and the SPA falls back to the
				// per-directory endpoints below.
				const { entry, chat } = await this.#current();
				const cached = await this.#cachedSnapshot(chat);
				if (cached) {
					return new Response(cached.body, {
						headers: { 'content-type': 'application/json' },
					});
				}
				const pair = this.#sandboxPair(entry);
				await this.#restoreProject(pair, entry, chat);
				const probe = await pair.sb.exec(`test -d ${JSON.stringify(`${this.#repoRoot(entry)}/.git`)}`);
				if (probe.exitCode !== 0) return refuse(404, 'no snapshot yet');
				await this.#saveSnapshot(pair.sb, entry, chat, 'fill');
				const built = await this.#cachedSnapshot(chat);
				if (!built) return refuse(404, 'no snapshot yet');
				return new Response(built.body, { headers: { 'content-type': 'application/json' } });
			}
			case 'GET /api/files': {
				const { entry, chat } = await this.#current();
				const path = url.searchParams.get('path') ?? entry.dir;
				// The same containment the write route applies, and this is the half that
				// is deployed: a read was jailed only to the REPO, so the file pane served
				// any file in the checkout — the sandbox's own secrets included (#1225).
				const rel = underProject(path, entry.dir);
				if (rel === null) return refuse(403, `reads are limited to ${entry.dir}/`);
				const pair = this.#sandboxPair(entry);
				await this.#restoreProject(pair, entry, chat);
				// Through the PROJECT-rooted workspace, so the read is confined twice. NOTE
				// the asymmetry with the local server: `ContainerWorkspace.resolveWithin` is
				// purely lexical — the files live in the container, so it cannot realpath the
				// way `LocalWorkspace` does. A symlink the turn created inside the project is
				// therefore followed here, and the normalised check above is the load-bearing
				// half. Closing that needs a resolve hop through `sb.exec`.
				const projectWs = this.#projectWs(pair.sb, entry.dir);
				try {
					return json(200, { path, entries: await projectWs.listFiles(rel) });
				} catch {
					return refuse(404, `no such directory: ${path}`);
				}
			}
			case 'GET /api/file': {
				const { entry } = await this.#current();
				const path = url.searchParams.get('path');
				if (!path) return refuse(400, 'path required');
				const rel = underProject(path, entry.dir);
				if (rel === null) return refuse(403, `reads are limited to ${entry.dir}/`);
				try {
					return json(200, {
						path,
						content: await this.#projectWs(this.#sandbox(entry), entry.dir).readFile(rel),
					});
				} catch {
					return refuse(404, `no such file: ${path}`);
				}
			}
			case 'PUT /api/file': {
				const { entry, chat } = await this.#current();
				const { path, content } = (await req.json().catch(() => ({}))) as {
					path?: string;
					content?: string;
				};
				if (!path || content === undefined)
					return refuse(400, 'path and content required');
				// The same containment the local server applies, and this is the half that
				// is deployed: judged on the NORMALISED path, never the text. A `..` segment
				// after the project prefix passes a `startsWith` test and still names a file
				// anywhere in the repo — which the repo-rooted workspace writes happily,
				// because its own jail only refuses paths that leave the REPO (#1225).
				const rel = withinProject(path, entry.dir);
				if (rel === null) return refuse(403, `writes are limited to ${entry.dir}/`);
				// Through the PROJECT-rooted workspace, so the write is confined twice: once
				// by the check above, and again by that workspace's own jail, which is also
				// what judges a symlink pointing out of the project.
				if (this.#busy) return this.#refuseBusy();
				const building = this.#claimStudio(entry);
				if (building) return building;
				this.#occupy(`saving a file in project "${entry.name}"`);
				try {
					await this.#markMadeHere(entry);
					const pair = this.#sandboxPair(entry);
					await this.#restoreProject(pair, entry, chat);
					await this.#projectWs(pair.sb, entry.dir).writeFile(rel, content);
					const sourcePath = entry.directory === '.' ? rel : `${entry.directory}/${rel}`;
					await checkedExec(pair.sb, `git -c core.hooksPath=/dev/null add -- ${shellQuote(sourcePath)} && git -c core.hooksPath=/dev/null -c user.name=Substrat -c user.email=builder@substrat.invalid commit --allow-empty -m 'Save source'`, this.#repoRoot(entry));
					await this.#saveSource(pair, entry, chat);
					// Patch the stored snapshot so a reload before the next commit still
					// shows this save. Best-effort: absent snapshot → next commit builds it.
					// Inside the claim, or a turn's newer snapshot could be written over.
					try {
						const key = this.#snapshotKey(chat);
						const obj = await this.#cachedSnapshot(chat);
						if (obj) {
							const snap = (await obj.json()) as { files: Record<string, string> };
							// `rel`, not a slice of the raw path: the slice of a traversal path
							// keyed the snapshot under `../../…`, so the entry a reload read back
							// was not the file that had been written.
							snap.files[rel] = content;
							await this.ctx.storage.put(key, JSON.stringify(snap));
						}
					} catch {
						/* read path falls back to per-file endpoints */
					}
				} finally { this.#releaseStudio(); }
				return json(200, { ok: true });
			}
			case 'GET /api/providers':
				return json(200, hostedProviderCatalog(this.env));
			case 'GET /api/models': {
				const provider = url.searchParams.get('provider');
				if (!provider) return refuse(400, 'provider required');
				try {
					return json(200, { models: await listModelsHosted(this.env, provider) });
				} catch (err) {
					return problemResponse(providerRefusal(err));
				}
			}
			case 'POST /api/model': {
				if (this.#busy) return this.#refuseBusy('cannot switch model now');
				const { spec } = (await req.json().catch(() => ({}))) as { spec?: string };
				if (!spec) return refuse(400, 'spec required (provider:model)');
				try {
					const r = resolveModelHosted(this.env, spec);
					await this.ctx.storage.put('modelSpec', spec);
					return json(200, { spec, endpoint: r.endpoint, endpointSource: 'worker secret' });
				} catch (err) {
					return problemResponse(providerRefusal(err));
				}
			}
			case 'GET /api/history': {
				const { chat } = await this.#current();
				// Role and text: whose each message is stays in the agent (history-erasure.ts).
				return json(200, plainHistory((await this.#state(chat.id)).history));
			}
			case 'GET /api/projects': {
				const reg = await this.#registry();
				const sorted = [...reg.projects].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
				return json(200, { current: reg.currentId, projects: sorted });
			}
			case 'POST /api/projects': {
				if (this.#busy) return this.#refuseBusy();
				this.#occupy('creating a project');
				try {
					const body = await req.json() as { name?: string; slug?: string; repository?: unknown };
					const name = body.name?.trim() || 'Untitled';
					const repository = body.repository === undefined ? undefined : projectRepository.parse(body.repository);
					if (repository && repository.kind !== 'github') return refuse(400, 'hosted repositories are created by the platform');
					if (repository) await this.#access({ repository } as ProjectEntry, 'read', this.#tenant);
					const slug = body.slug ?? `${this.#tenantSlug || this.#tenant}/draft-${ulid().toLowerCase()}`;
					return json(200, await this.#createProject(name, slug, repository));
				} finally { this.#occupant = null; }
			}
			case 'POST /api/projects/select': {
				if (this.#busy) return this.#refuseBusy();
				const { id } = (await req.json().catch(() => ({}))) as { id?: string };
				const reg = await this.#registry();
				const entry = reg.projects.find((p) => p.id === id);
				if (!entry) return refuse(404, `no project ${id}`);
				reg.currentId = entry.id;
				await this.#save(reg);
				return json(200, entry);
			}
			case 'POST /api/projects/remove': {
				if (this.#busy) return this.#refuseBusy();
				const { id } = (await req.json().catch(() => ({}))) as { id?: string };
				const entry = (await this.#registry()).projects.find((p) => p.id === id);
				if (!entry) return refuse(404, `no project ${id}`);
				// Claimed for its vertical, so a build of it waits until the removal is over rather than
				// pushing to (or recreating) a repository being deleted (#2952).
				const building = this.#claimStudio(entry);
				if (building) return building;
				this.#occupy(`removing project "${entry.name}"`);
				try {
					await deleteProject(entry, this.#projectHold());
					return json(200, { removed: entry.id, current: (await this.#registry()).currentId });
				} finally { this.#releaseStudio(); }
			}
			case 'PUT /api/project': {
				if (this.#busy) return this.#refuseBusy();
				const { name } = (await req.json().catch(() => ({}))) as { name?: string };
				if (!name?.trim()) return refuse(400, 'name required');
				const { entry } = await this.#current();
				entry.name = name.trim();
				entry.nameSource = 'user';
				entry.updatedAt = new Date().toISOString();
				await this.#putEntry(entry);
				return json(200, entry);
			}
			case 'GET /api/chats': {
				const { entry, chat } = await this.#current();
				const repository = entry.repository;
				const chats = [...(entry.chats ?? [])].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).map((c) => ({
					...c,
					status: chatStatus(c),
					// A GitHub project's chat merges by pull request, never from here (chats.ts).
					...(repository.kind === 'github' && c.revision ? { compareUrl: compareUrl(repository, c) } : {}),
				}));
				return json(200, { current: chat.id, base: repository.branch, merge: repository.kind === 'github' ? 'pull-request' : 'studio', chats });
			}
			case 'POST /api/chats': {
				// A new chat is a fresh conversation AND a fresh branch, started from the base on the
				// next checkout — so nothing another chat did and has not merged is in its tree.
				if (this.#busy) return this.#refuseBusy();
				const { entry } = await this.#current();
				const chat = newChat(ulid(), new Date().toISOString());
				entry.chats = [...(entry.chats ?? []), chat];
				entry.currentChatId = chat.id;
				await this.#putEntry(entry);
				return json(200, chat);
			}
			case 'POST /api/chats/select': {
				if (this.#busy) return this.#refuseBusy();
				const { id } = (await req.json().catch(() => ({}))) as { id?: string };
				const { entry } = await this.#current();
				const chat = entry.chats?.find((c) => c.id === id);
				if (!chat) return refuse(404, `no chat ${id}`);
				entry.currentChatId = chat.id;
				await this.#putEntry(entry);
				return json(200, chat);
			}
			case 'POST /api/chats/remove': {
				// The conversation and its caches go; the branch stays in the repository, where a
				// pull request may still name it.
				if (this.#busy) return this.#refuseBusy();
				const { id } = (await req.json().catch(() => ({}))) as { id?: string };
				const { entry } = await this.#current();
				if (!entry.chats?.some((c) => c.id === id)) return refuse(404, `no chat ${id}`);
				const next = withoutChat(entry, id!);
				if (!next) return refuse(409, 'a project keeps at least one chat');
				// What the chat's turns say about the project is kept in the write that takes the chat off it.
				if (await this.#madeHere(entry)) next.entry.madeHere = true;
				await this.#putEntry(next.entry);
				await this.ctx.storage.delete(chatStorageKeys(next.removed.id));
				return json(200, { removed: next.removed.id, current: next.entry.currentChatId });
			}
			case 'POST /api/chats/merge': {
				// The one way a studio project's base moves: the current chat's branch merged into
				// it, only through green gates when the base moved on meanwhile (repositories.ts).
				if (this.#busy) return this.#refuseBusy();
				const { entry, chat } = await this.#current();
				if (entry.repository.kind === 'github') {
					return refuse(409, chat.revision
						? `a GitHub project merges by pull request: ${compareUrl(entry.repository, chat)}`
						: 'this chat has no commits to merge yet');
				}
				const building = this.#claimStudio(entry);
				if (building) return building;
				this.#occupy(`merging "${chat.title}" into ${entry.repository.branch} in project "${entry.name}"`);
				try {
					const pair = this.#sandboxPair(entry);
					await this.#restoreProject(pair, entry, chat);
					if (chatStatus(chat) === 'empty') return refuse(409, 'this chat has no commits to merge yet');
					const result = await mergeIntoBase(
						pair.sb,
						await this.#access(entry, 'write', this.#tenant),
						this.#repoRoot(entry),
						chat.branch,
						entry.repository.branch,
						async () => gateReport(await runGates(this.#sourceWs(pair.sb, entry), entry.directory, standaloneGates(entry.directory))),
					);
					if (!result.ok) return refuse(409, result.detail);
					if (result.how === 'merge') {
						chat.revision = result.revision;
						await this.#saveSnapshot(pair.sb, entry, chat, 'commit');
					}
					chat.mergedRevision = chat.revision;
					entry.revision = result.revision;
					chat.updatedAt = entry.updatedAt = new Date().toISOString();
					await this.#putEntry(entry);
					return json(200, { how: result.how, revision: result.revision, base: entry.repository.branch });
				} finally { this.#releaseStudio(); }
			}
			default:
				return refuse(503, 'not hosted yet: /api/dev (preview processes) lands with the #626 follow-ups');
		}
	}
}

/** What a `project-source` read is for, as the worker names it, in a busy refusal's words. */
function sourcePurpose(purpose: string | null, project: string): string {
	switch (purpose) {
		case 'preview': return `a sample-data preview of project "${project}"`;
		case 'data-preview': return `a production-data preview of project "${project}"`;
		case 'release': return `a release of project "${project}"`;
		default: return `reading the source of project "${project}"`;
	}
}

function json(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' },
	});
}
