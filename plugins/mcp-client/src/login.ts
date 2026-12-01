import { createServer, type Server } from 'node:http';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import type { McpLogin } from '@unagent/contracts';
import { CALLBACK_PORT, type StoredOAuth } from './oauth.ts';

const LOGIN_TIMEOUT_MS = 5 * 60_000;

const page = (title: string, text: string): string =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;margin:4em auto;max-width:32em"><h2>${title}</h2><p>${text}</p></body>`;

const listen = (server: Server): Promise<void> => new Promise((resolve, reject) => {
  server.once('error', (error: NodeJS.ErrnoException) => reject(error.code === 'EADDRINUSE' ? new Error(`port ${CALLBACK_PORT} is in use; finish or cancel the other login first`) : error));
  server.listen(CALLBACK_PORT, '127.0.0.1', () => resolve());
});

/**
 * Starts the OAuth authorization-code flow with PKCE for an MCP server:
 * discovery and dynamic client registration through the SDK, then a
 * one-shot callback server on 127.0.0.1. Returns the URL to open; `done`
 * settles once the browser came back and the code was exchanged for
 * tokens, or after five minutes.
 */
export const startLogin = async (provider: StoredOAuth, serverUrl: string): Promise<McpLogin> => {
  let authorizationUrl: URL | undefined;
  provider.onRedirect = (url) => (authorizationUrl = url);
  const state = provider.newState();
  const server = createServer();
  await listen(server);
  const close = (): void => {
    provider.onRedirect = undefined;
    server.close();
  };
  try {
    if ((await auth(provider, { serverUrl })) === 'AUTHORIZED') {
      close();
      return { url: '', done: Promise.resolve() };
    }
  } catch (error) {
    close();
    throw error;
  }
  if (authorizationUrl === undefined) {
    close();
    throw new Error('the server did not provide a login URL');
  }
  const done = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      close();
      reject(new Error('login timed out after 5 minutes'));
    }, LOGIN_TIMEOUT_MS);
    server.on('request', (request, response) => {
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${CALLBACK_PORT}`);
      if (url.pathname !== '/callback') {
        response.writeHead(404).end();
        return;
      }
      const finish = (ok: boolean, text: string, error?: Error): void => {
        response.writeHead(ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8' }).end(page(ok ? 'Logged in' : 'Login failed', text));
        clearTimeout(timer);
        close();
        if (ok) resolve();
        else reject(error ?? new Error(text));
      };
      const code = url.searchParams.get('code');
      if (url.searchParams.get('state') !== state) return finish(false, 'The login state did not match; start the login again.');
      if (code === null) return finish(false, url.searchParams.get('error_description') ?? url.searchParams.get('error') ?? 'No authorization code.');
      auth(provider, { serverUrl, authorizationCode: code }).then(
        () => finish(true, 'You can close this tab and return to unAgent.'),
        (error: unknown) => finish(false, error instanceof Error ? error.message : String(error), error instanceof Error ? error : undefined),
      );
    });
  });
  done.catch(() => undefined);
  return { url: authorizationUrl.href, done };
};
