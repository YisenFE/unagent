/**
 * Synthetic SSE bodies that follow the documented streaming formats. They are
 * not captured from live services; real-API checks run via scripts/smoke-model.ts.
 */
const event = (payload: object | string, newline = '\n', prefix = 'data: '): string =>
  `${prefix}${typeof payload === 'string' ? payload : JSON.stringify(payload)}${newline}${newline}`;

const delta = (value: object, finish: string | null = null): object => ({ choices: [{ index: 0, delta: value, finish_reason: finish }] });

/** OpenAI style: id/name only in the first fragment, usage in a trailing chunk with empty choices, [DONE]. */
export const OPENAI_STYLE = [
  event(delta({ role: 'assistant', content: '' })),
  event(delta({ content: 'Let me ' })),
  event(delta({ content: 'check.' })),
  event(delta({ tool_calls: [{ index: 0, id: 'call_abc', type: 'function', function: { name: 'read_file', arguments: '' } }] })),
  event(delta({ tool_calls: [{ index: 0, function: { arguments: '{"pa' } }] })),
  event(delta({ tool_calls: [{ index: 0, function: { arguments: 'th":"a.txt"}' } }] })),
  event(delta({}, 'tool_calls')),
  event({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 4 } } }),
  event('[DONE]'),
].join('');

/** vLLM / DeepSeek style: CRLF, "data:" without a space, two interleaved calls, usage with finish, no [DONE]. */
export const VLLM_STYLE = [
  event(delta({ content: 'Two calls.' }), '\r\n', 'data:'),
  event(delta({ tool_calls: [{ index: 1, id: 'c2', function: { name: 'glob', arguments: '{"pattern":' } }] }), '\r\n', 'data:'),
  event(delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: '{"path":"b"}' } }] }), '\r\n', 'data:'),
  event(delta({ tool_calls: [{ index: 1, function: { arguments: '"*.ts"}' } }] }), '\r\n', 'data:'),
  event({ ...delta({}, 'tool_calls'), usage: { prompt_tokens: 30, completion_tokens: 9 } }, '\r\n', 'data:'),
].join('');

export const BROKEN_ARGS = [
  event(delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: '{"path":' } }] })),
  event(delta({}, 'tool_calls')),
  event('[DONE]'),
].join('');

/** DeepSeek style: usage only on the final chunk, cache hit/miss counts and reasoning tokens. */
export const DEEPSEEK_USAGE = [
  event({ ...delta({ content: 'hi' }), usage: null }),
  event({
    ...delta({}, 'stop'),
    usage: {
      prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050,
      prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 200,
      completion_tokens_details: { reasoning_tokens: 30 },
    },
  }),
  event('[DONE]'),
].join('');

/** DeepSeek thinking mode: reasoning_content streams before content and tool calls. */
export const DEEPSEEK_THINKING = [
  event(delta({ role: 'assistant', content: null, reasoning_content: 'Need the ' })),
  event(delta({ reasoning_content: 'file first.' })),
  event(delta({ content: 'Reading.' })),
  event(delta({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } }] })),
  event(delta({}, 'tool_calls')),
  event('[DONE]'),
].join('');

/** DeepSeek web tools: one search step, server_tool_calls and annotations whole in the final chunk (per its docs). */
export const DEEPSEEK_SERVER_STEPS = [
  { index: 0, calls: [{ index: 0, id: 'srvtoolu_01', type: 'deepseek_web_search', kind: 'search', action: { type: 'search', queries: ['unagent'] }, status: 'completed', sources: [{ type: 'web', url: 'https://example.com/a', title: 'A' }] }] },
  { index: 1, calls: [{ index: 0, id: 'srvtoolu_rl_02', type: 'deepseek_read_url', kind: 'read_link', action: { type: 'read_link', url: 'https://example.com/post' }, status: 'completed', page: { url: 'https://example.com/post', title: 'Post' }, signature: 'sig-abc' }] },
];
export const DEEPSEEK_SEARCH = [
  event({ choices: [{ index: 0, delta: {}, finish_reason: null, server_tool_event: { type: 'call_started', step: 0, call: 0 } }] }),
  event(delta({ content: 'Found it.' })),
  event({ ...delta({ server_tool_calls: DEEPSEEK_SERVER_STEPS, annotations: [] }, 'stop'), usage: { prompt_tokens: 40, completion_tokens: 5 } }),
  event('[DONE]'),
].join('');
