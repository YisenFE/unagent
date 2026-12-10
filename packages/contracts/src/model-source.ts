import type { ModelInfo } from './model-directory.ts';
import type { PluginDefinition } from './plugin.ts';

/** One model an endpoint says it serves, ready for the directory to load. */
export interface DiscoveredModel {
  /** The name `/model` takes: lowercase letters, digits and dashes. */
  name: string;
  /** The endpoint it came from, e.g. "relay": every model of one endpoint shares its key. */
  provider: string;
  description: string;
  contextWindow: number;
  /** The model plugin that serves it, e.g. model-openai-compat. */
  plugin: PluginDefinition<unknown>;
  /** That plugin's config, with the endpoint's own `model` id filled in. */
  config: unknown;
  /** The rest of what the endpoint said, for `/model` to show. */
  info?: ModelInfo;
}

/**
 * A source of models for `/model`: an ordinary architecture plugin, so it runs in
 * the daemon process with network access while the adapter code stays out of the
 * kernel. A source fails soft — an endpoint that is down returns no models and
 * never stops the daemon from starting.
 */
export interface ModelSource {
  list(): Promise<DiscoveredModel[]>;
}

/** Legacy cap, used only by {@link legacyModelNameFor} when reading old session logs. */
const LEGACY_MAX_NAME = 32;
const NAME_TAIL = 3;

/** FNV-1a, 3 chars, also used for ids that normalize to nothing usable. */
const hash = (text: string): string => {
  let value = 0x811c9dc5;
  for (const char of text) {
    value ^= char.codePointAt(0) ?? 0;
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value.toString(36).padStart(NAME_TAIL, '0').slice(-NAME_TAIL);
};

const normalizeModelId = (id: string): string =>
  id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * A vendor id as a `/model` name: lowercase letters, digits and dashes. The whole
 * id is preserved; there is no length cap. Truncating long ids used to make
 * distinct models collapse onto one name: `model_api/example-serving-test-20261128`
 * was shortened to `model-api-example-serving-t-9x4`, exactly the name of
 * `model_api/example-serving-t-9x4`.
 */
export const modelNameFor = (id: string): string => {
  const cleaned = normalizeModelId(id);
  // Names must start with a lowercase letter (the daemon's model-name rule).
  const headed = cleaned.replace(/^[^a-z]+/, '');
  return headed === '' ? `model-${hash(id)}` : headed;
};

/**
 * The pre-0.1 naming rule: a 32-char cap with a 3-char hash tail. Kept only to
 * resolve model names persisted by older session logs during resume; new names
 * come from {@link modelNameFor}.
 */
export const legacyModelNameFor = (id: string): string => {
  const cleaned = normalizeModelId(id);
  if (cleaned === '') return `model-${hash(id)}`;
  if (cleaned.length <= LEGACY_MAX_NAME && /^[a-z]/.test(cleaned)) return cleaned;
  const head = cleaned.replace(/^[^a-z]+/, '').slice(0, LEGACY_MAX_NAME - NAME_TAIL - 1) || 'model';
  return `${head}-${hash(id)}`;
};
