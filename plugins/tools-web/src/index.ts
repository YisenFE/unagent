import { definePlugin } from '@unagent/contracts';
import { createWebFetch } from './fetch.ts';

export { MAX_BYTES, MAX_REDIRECTS, createWebFetch, isPublicAddress, type FetchOptions } from './fetch.ts';
export { htmlToText } from './html.ts';

/**
 * web_fetch from the daemon process (shell commands stay without network).
 * Each call is approved per domain; private and loopback addresses are
 * refused whatever the approval.
 */
export const toolsWeb = definePlugin<undefined>({
  name: 'tools-web',
  description: 'Fetches public web pages as text.',
  inject: ['tools'],
  resolveConfig: () => undefined,
  apply(ctx) {
    ctx.effect(() => ctx.get('tools').register(createWebFetch()));
  },
});
