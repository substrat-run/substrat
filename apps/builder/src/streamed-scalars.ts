import { sameSourceBuildScalars, sourceBuildScalars, sourceBuildScalarsOf, type SourceBuildRequest } from '@substrat-run/contracts';

/**
 * Whether the scalars a control plane sent beside a streamed request (`SourceBuildService.buildStream`)
 * differ from the ones this builder parsed out of that request. The control plane decided the push
 * (who, which app, which version) by its own parse of the bytes before the snapshot, never holding
 * the snapshot, and this parse read the same bytes: a difference means the two disagree about what
 * was asked, and the build is refused. Scalars that do not parse differ too.
 */
export function streamedScalarsDiffer(scalars: unknown, request: SourceBuildRequest): boolean {
	const judged = sourceBuildScalars.safeParse(scalars);
	return !judged.success || !sameSourceBuildScalars(judged.data, sourceBuildScalarsOf(request));
}
