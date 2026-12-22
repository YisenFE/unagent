import type { JsonValue, ModelEvent, ProviderBlocks } from '@unagent/contracts';

/**
 * Provider tag stamped on assistant `raw` blocks written by this plugin.
 * Kept equal to the plugin name so the log record is self-identifying.
 */
export const RESPONSES_PROVIDER = 'model-openai-responses';

/** Responses request `include` value that returns encrypted reasoning items. */
export const ENCRYPTED_CONTENT_INCLUDE = 'reasoning.encrypted_content';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A complete Responses `reasoning` output item (summary + optional encrypted_content). */
export const isReasoningItem = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && value.type === 'reasoning';

/**
 * Shape persisted inside {@link ProviderBlocks.content} for one assistant step:
 * the model that produced the items plus every complete reasoning item, in order.
 */
export interface ResponsesReasoningRawContent {
  model: string;
  items: Record<string, unknown>[];
}

/**
 * Return the stored reasoning items only when the raw block is owned by this
 * provider and was produced by the exact same model. Anything else — another
 * provider/model, an Anthropic-style block array, or malformed content — is
 * discarded so the generic text/tool-call conversion is used instead.
 */
export const readReasoningItems = (raw: ProviderBlocks | undefined, model: string): Record<string, unknown>[] => {
  if (raw === undefined || raw.provider !== RESPONSES_PROVIDER) return [];
  const rawContent: unknown = raw.content;
  const content = isRecord(rawContent) ? rawContent : undefined;
  if (content === undefined || typeof content.model !== 'string' || content.model !== model) return [];
  const items: unknown = content.items;
  if (!Array.isArray(items)) return [];
  return items.filter(isReasoningItem);
};

/** Build the single `message.raw` event aggregating all reasoning items of a step. */
export const reasoningRawEvent = (model: string, items: readonly Record<string, unknown>[]): ModelEvent | undefined => {
  if (items.length === 0) return undefined;
  // Items originate from parsed SSE JSON; a round trip guarantees the JsonValue
  // contract and detaches the live state maps from the persisted payload.
  const content = JSON.parse(JSON.stringify({ model, items })) as JsonValue;
  return { type: 'message.raw', provider: RESPONSES_PROVIDER, content };
};

/**
 * Capability latch for one long-lived provider (or shared by an auto wrapper).
 * A gateway that rejects `include: ["reasoning.encrypted_content"]` or the
 * replayed encrypted reasoning items answers 400; after that we drop both
 * fidelity features for every later step instead of repeating the failure.
 */
export interface ResponsesReasoningCapabilities {
  includeEncryptedContent: boolean;
  replayReasoningItems: boolean;
  degraded: boolean;
  degradationReason: string | null;
}

export const createResponsesReasoningCapabilities = (): ResponsesReasoningCapabilities => ({
  includeEncryptedContent: true,
  replayReasoningItems: true,
  degraded: false,
  degradationReason: null,
});

/** Flip the latch to the compatibility mode. Returns false when already latched. */
export const degradeResponsesReasoning = (cap: ResponsesReasoningCapabilities, reason: string): boolean => {
  if (cap.degraded) return false;
  cap.includeEncryptedContent = false;
  cap.replayReasoningItems = false;
  cap.degraded = true;
  cap.degradationReason = reason;
  return true;
};
