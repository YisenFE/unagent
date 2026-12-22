import type { ModelEvent, ModelProvider, ModelRequest } from '@unagent/contracts';
import { buildResponsesBody, type ResponsesBodyOptions } from './responses-messages.ts';
import {
  closingResponsesEvents,
  createResponsesStreamState,
  mapResponsesEvent,
} from './responses-sse.ts';
import { readSseData } from './sse.ts';

export interface OpenAiResponsesOptions extends ResponsesBodyOptions {
  baseUrl: string;
  apiKey: string | undefined;
  headers: Record<string, string>;
  includeUsage: boolean;
  fetch?: typeof fetch;
}

export class ResponsesHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ResponsesHttpError';
    this.status = status;
  }
}

const errorText = async (response: Response): Promise<string> => {
  const body = await response.text().catch(() => '');
  return `model endpoint returned HTTP ${response.status}: ${body.slice(0, 500)}`;
};

export class OpenAiResponsesProvider implements ModelProvider {
  readonly id: string;
  readonly displayName: string;
  private readonly options: OpenAiResponsesOptions;

  constructor(options: OpenAiResponsesOptions) {
    if (!options.baseUrl || options.baseUrl.trim() === '') throw new Error('model-openai-responses: baseUrl is required');
    if (!options.model || options.model.trim() === '') throw new Error('model-openai-responses: model is required');
    this.options = options;
    this.id = `openai-responses:${options.model}`;
    this.displayName = options.model;
  }

  async *stream(request: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelEvent> {
    const body = buildResponsesBody(request, {
      model: this.options.model,
      reasoningEffort: this.options.reasoningEffort ?? null,
      reasoningSummary: this.options.reasoningSummary ?? null,
    });
    const url = `${this.options.baseUrl.replace(/\/+$/, '')}/responses`;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      ...this.options.headers,
    };
    if (this.options.apiKey !== undefined) headers.authorization = `Bearer ${this.options.apiKey}`;

    const response = await (this.options.fetch ?? fetch)(url, {
      method: 'POST',
      signal,
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok || response.body === null) throw new ResponsesHttpError(response.status, await errorText(response));

    const state = createResponsesStreamState();
    const events = (events: ModelEvent[]): ModelEvent[] =>
      this.options.includeUsage ? events : events.filter((event) => event.type !== 'usage');
    for await (const data of readSseData(response.body, signal)) {
      if (data.trim() === '[DONE]') break;
      let event: unknown;
      try {
        event = JSON.parse(data);
      } catch {
        continue;
      }
      yield* events(mapResponsesEvent(event, state));
    }
    if (state.failed !== undefined) throw new Error(`model-openai-responses: ${state.failed}`);
    yield* events(closingResponsesEvents(state));
  }
}
