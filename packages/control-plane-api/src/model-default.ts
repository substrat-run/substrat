import { z } from '@substrat-run/contracts';
import { listedModel, selectableModelIds, type ModelPurpose } from '@substrat-run/model-providers';

/** The fields of a declared setting this check reads; every other field is left to the manifest's own parse. */
export interface DeclaredSetting {
	readonly key: string;
	readonly kind?: string | undefined;
	readonly purpose?: string | undefined;
	readonly default?: string | undefined;
}

const PURPOSES: readonly ModelPurpose[] = ['chat', 'embeddings'];

/**
 * D-102: a model setting's declared `default` must be a model the catalog lists for the setting's
 * purpose at `now` (`listedModel`: a deprecated chat model, or a replaced embedding model until its
 * sunset, still counts). The one check, run when the control plane records a pushed version or
 * registers an app's settings, and again when it admits a version; listing, reading, promoting and
 * serving a version run no check.
 *
 * Answers the refusal's text, or null when every declared default is listed. The text names each
 * refused setting, its default and its purpose, then the ids the catalog offers once per purpose, and
 * says why the control plane checks this: the CLI cannot, since it may not depend on the catalog.
 */
export function modelDefaultRefusal(envSpec: readonly DeclaredSetting[] | undefined, now: number): string | null {
	const problems: string[] = [];
	const named = new Set<ModelPurpose>();
	let undeclared = false;
	for (const spec of envSpec ?? []) {
		if (spec.kind !== 'model' || !spec.default) continue;
		const purpose = spec.purpose ?? 'chat';
		if (!isPurpose(purpose)) {
			problems.push(`the model setting '${spec.key}' names the purpose '${purpose}', which the model catalog does not know`);
			continue;
		}
		if (listedModel(spec.default, purpose, now)) continue;
		named.add(purpose);
		if (spec.purpose === undefined) undeclared = true;
		problems.push(
			`the ${purpose} model setting '${spec.key}' declares the default '${spec.default}', which the model catalog does not list for ${purpose} settings`,
		);
	}
	if (problems.length === 0) return null;
	const offered = PURPOSES.filter((purpose) => named.has(purpose)).map(
		(purpose) => `for ${purpose} settings: ${selectableModelIds(purpose).join(', ') || 'none'}`,
	);
	return [
		`A model setting's declared default is refused: ${problems.join('; ')}.`,
		...(offered.length > 0 ? [`The model catalog's current models ${offered.join('; ')}.`] : []),
		...(undeclared
			? ['A model setting that names no purpose is a chat setting.']
			: []),
		'The control plane checks declared model defaults when it records a pushed version, registers an app and admits a version, because the CLI cannot: it may not depend on the model catalog.',
	].join(' ');
}

/** The fields this check reads off one stored setting, each read on its own. */
const storedSetting = z.object({
	key: z.string().min(1),
	kind: z.string().optional(),
	purpose: z.string().optional(),
	default: z.string().optional(),
});

/** What `storedModelSettings` read from a stored manifest. */
export type StoredModelSettings =
	| { readonly ok: true; readonly envSpec: readonly DeclaredSetting[] }
	| { readonly ok: false; readonly refusal: string };

/**
 * The declared settings of a version's stored manifest, read for `modelDefaultRefusal` at admit. Each
 * setting is read on its own and only for the fields the check needs, so a setting today's full parse
 * would refuse for another reason neither hides the others nor escapes the check. A manifest, an
 * `envSpec` or a setting that cannot be read at all is refused, so nothing unread is admitted. A version
 * that retained no manifest declares no setting.
 */
export function storedModelSettings(manifestJson: string | null | undefined): StoredModelSettings {
	if (!manifestJson) return { ok: true, envSpec: [] };
	let declared: unknown;
	try {
		declared = (JSON.parse(manifestJson) as { envSpec?: unknown } | null)?.envSpec;
	} catch {
		return { ok: false, refusal: unreadable('its stored manifest is not JSON') };
	}
	if (declared === undefined || declared === null) return { ok: true, envSpec: [] };
	if (!Array.isArray(declared)) return { ok: false, refusal: unreadable('its stored envSpec is not a list') };
	const envSpec: DeclaredSetting[] = [];
	const broken: string[] = [];
	declared.forEach((item: unknown, index) => {
		const read = storedSetting.safeParse(item);
		if (read.success) envSpec.push(read.data);
		else broken.push(`envSpec[${index}]`);
	});
	if (broken.length > 0) {
		return { ok: false, refusal: unreadable(`${broken.join(', ')} ${broken.length === 1 ? 'is' : 'are'} not a setting with a \`key\`, and a string \`kind\`, \`purpose\` and \`default\` where present`) };
	}
	return { ok: true, envSpec };
}

function unreadable(why: string): string {
	return `The version's model settings cannot be read, so their declared defaults cannot be checked against the model catalog: ${why}`;
}

function isPurpose(purpose: string): purpose is ModelPurpose {
	return (PURPOSES as readonly string[]).includes(purpose);
}
