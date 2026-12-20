import { substratError } from '@substrat-run/contracts';
import { MODEL_CATALOG, selectableModel, type ModelPurpose } from '@substrat-run/model-providers';

/** A vertical's model settings as the module remembers them: every model key, and which of them embed. */
export interface ModelSettingKeys {
  readonly modelKeys: string[];
  /** The model keys whose purpose is `embeddings`; every other model key is a chat setting. */
  readonly embeddingKeys: string[];
}

type DeclaredSetting = { key: string; kind?: string | undefined; purpose?: string | undefined };

function knownPurpose(purpose: string | undefined): purpose is ModelPurpose | undefined {
  return purpose === undefined || purpose === 'chat' || purpose === 'embeddings';
}

/**
 * The model settings an env-spec declares (D-102), for the module to remember. A model setting whose
 * purpose this dashboard does not know is left out, so it is never remembered as a chat setting; the
 * worker refuses every write to it (`modelPurposesOf`).
 */
export function modelSettingKeysOf(spec: readonly DeclaredSetting[]): ModelSettingKeys {
  const models = spec.filter((s) => s.kind === 'model' && knownPurpose(s.purpose));
  return { modelKeys: models.map((s) => s.key), embeddingKeys: models.filter((s) => s.purpose === 'embeddings').map((s) => s.key) };
}

/** Every model setting an env-spec declares with the purpose it names, `chat` where it names none. */
export function modelPurposesOf(spec: readonly DeclaredSetting[]): Map<string, string> {
  return new Map(spec.filter((s) => s.kind === 'model').map((s) => [s.key, s.purpose ?? 'chat']));
}

/** Each model key with its purpose: `embeddings` for the embedding keys, `chat` for the rest. */
export function modelPurposes(modelKeys: Iterable<string>, embeddingKeys: ReadonlySet<string>): Map<string, ModelPurpose> {
  return new Map([...modelKeys].map((key) => [key, embeddingKeys.has(key) ? 'embeddings' : 'chat']));
}

/**
 * The one refusal for a `kind: 'model'` environment setting (#1054): a new value must be a
 * model the platform catalog lists for the setting's purpose (D-102). Both doors that write one call it — the worker before any
 * effect (the Environment tab's PUT, the install form) and the module operation itself, so a
 * caller that reaches `dashboard/set-app-env` some other way gets the same problem document
 * rather than a stored value nothing priced.
 *
 * A value already stored for that key passes unchanged: a row saved before the setting became
 * a model kind stays readable and re-submittable until someone picks a listed model. It does not
 * pass when the catalog holds it as a model of another purpose, nor when the caller answers no stored
 * value, as the module does for a key whose purpose the same write changes: a value of the old purpose
 * is then judged under the new one. A model setting is never a secret, so a secret entry for one is refused
 * too, and one whose purpose this dashboard does not know takes no value at all.
 */
export function refuseUnlistedModels(
  entries: readonly { key: string; value: string; secret?: boolean }[],
  modelPurposeOf: ReadonlyMap<string, string>,
  storedValueOf: (key: string) => string | null | undefined,
): void {
  for (const entry of entries) {
    const purpose = modelPurposeOf.get(entry.key);
    if (!entry.value || purpose === undefined) continue;
    if (!knownPurpose(purpose)) {
      throw substratError('validation_failed', `${entry.key} is a model setting for '${purpose}', which this dashboard does not know, so it takes no value`);
    }
    if (!entry.secret && (selectableModel(entry.value, purpose) || (storedValueOf(entry.key) === entry.value && !otherPurposeModel(entry.value, purpose)))) continue;
    // A semantic refusal, so no `errors` list: with one, the problem's detail becomes the generic
    // parse sentence, and this one names the setting the person has to change.
    throw substratError('validation_failed', `${entry.key} must be a listed ${purpose === 'embeddings' ? 'embedding' : 'chat'} model`);
  }
}

/** Whether the catalog holds `id` as a model of another purpose than `purpose`: such a stored value never passes unchanged. */
function otherPurposeModel(id: string, purpose: ModelPurpose): boolean {
  return MODEL_CATALOG.some((entry) => entry.id === id && entry.purpose !== purpose);
}
