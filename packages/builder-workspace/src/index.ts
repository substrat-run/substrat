/**
 * The builder studio's workspace seam and gate runner.
 * Design: docs/architecture/builder/studio.md §3 (the seam), §9.1 (tier-1 gates).
 */
export type {
	ExecOptions,
	ExecResult,
	ExposedPort,
	Workspace,
} from './workspace.js';
export { WorkspacePathError } from './workspace.js';

export { LocalWorkspace, localWorkspace, type LocalWorkspaceOptions } from './local.js';

export {
	ContainerWorkspace,
	type ContainerWorkspaceOptions,
	type SandboxLike,
} from './container.js';

export {
	continuationPrompt,
	defaultGates,
	formatGateRun,
	gateRepairPrompt,
	gateReport,
	MAX_CONTINUATIONS,
	MAX_GATE_REPAIRS,
	repairNeeded,
	checkModel,
	runGate,
	runGates,
	runInstall,
	standaloneGates,
	type GateName,
	type GateResult,
	type GateRun,
	type GateSpec,
	type GateStatus,
} from './gates.js';

export {
	changedFiles,
	commitTurn,
	ensureVerticalRepo,
	foreignChanges,
	isGitRepo,
	runTurn,
	workspaceBrief,
	type CommitOptions,
	type EnsureRepoResult,
	type RunTurnOptions,
	type TurnResult,
} from './turn.js';

export {
	runTurnLoop,
	type TurnLoopHooks,
	type TurnLoopInput,
	type TurnLoopResult,
} from './turn-loop.js';

export {
	SNAPSHOT_MAX_FILE_BYTES,
	gitPaths,
	isDependencyPath,
	snapshotWorkspace,
	type WorkspaceSnapshot,
} from './snapshot.js';

export {
	declaredEntry,
	type DeclareEntryOptions,
	declareProjectEntry,
	deriveEntryDeclaration,
	emitProjectEntry,
	ENTRY_DOOR,
	ENTRY_OUT,
	ENTRY_ROUTES,
	type EntryDeclaration,
} from './entry.js';

export {
	CLIENT_NAME,
	CLIENT_OUT,
	declareProjectClient,
	declaresClient,
	deriveClientDeclaration,
	emitProjectClient,
	type ClientDeclaration,
} from './client.js';

export {
	emitProjectModel,
	MODEL_ARTIFACT_PATH,
	MODEL_SOURCE_PATH,
	modelEmitWarning,
	type ModelEmitResult,
	type ModelEmitStatus,
} from './model.js';
