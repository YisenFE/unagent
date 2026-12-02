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

const MAX_NAME = 32;
const NAME_TAIL = 3;

/** FNV-1a, 3 chars: enough to keep two long vendor ids apart after truncation. */
const hash = (text: string): string => {
  let value = 0x811c9dc5;
  for (const char of text) {
    value ^= char.codePointAt(0) ?? 0;
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value.toString(36).padStart(NAME_TAIL, '0').slice(-NAME_TAIL);
};

/**
 * A vendor id as a `/model` name: lowercase, digits and dashes, at most 32
 * characters (`NAME` in the daemon's model settings). `model_api/example-chat-flash`
 * would lose the part that tells it apart, so a long id keeps a short hash of
 * itself instead.
 */
export const modelNameFor = (id: string): string => {
  const cleaned = id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (cleaned === '') return `model-${hash(id)}`;
  if (cleaned.length <= MAX_NAME && /^[a-z]/.test(cleaned)) return cleaned;
  const head = cleaned.replace(/^[^a-z]+/, '').slice(0, MAX_NAME - NAME_TAIL - 1) || 'model';
  return `${head}-${hash(id)}`;
};
