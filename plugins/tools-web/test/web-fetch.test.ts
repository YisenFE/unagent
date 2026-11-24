import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { asCallId, asSessionId, asTurnId, type ExecContext, type ToolResult } from '@unagent/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWebFetch, htmlToText, isPublicAddress } from '../src/index.ts';

const ctx = (): ExecContext => ({
  sessionId: asSessionId('s'), turnId: asTurnId('t'), callId: asCallId('c'), cwd: '/w', signal: new AbortController().signal,
  fs: { resolve: async (p) => p, readText: async () => '', writeText: async () => undefined, glob: async () => [] },
  shell: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false }) },
});

let server: Server;
let base: string;
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><head><style>x{}</style></head><body><h1>Title</h1><p>Hello &amp; <a href="/next">next</a></p><script>evil()</script></body></html>');
    } else if (req.url === '/same') {
      res.writeHead(302, { location: '/page' });
      res.end();
    } else if (req.url === '/away') {
      res.writeHead(302, { location: 'https://other.example/x' });
      res.end();
    } else {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('missing');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const loopbackFetch = createWebFetch({ allowAddress: (address) => address === '127.0.0.1' });
const output = (result: ToolResult): string => (result.status === 'ok' ? String(result.output) : `error: ${result.message}`);

describe('web_fetch', () => {
  it('returns the page as framed text and follows a same-host redirect', async () => {
    const text = output(await loopbackFetch.execute({ url: `${base}/same` }, ctx()));
    expect(text).toContain(`<fetched_page url="${base}/page" status="200">`);
    expect(text).toContain('untrusted content');
    expect(text).toContain('Title');
    expect(text).toContain('Hello & next (/next)');
    expect(text).not.toContain('evil');
  });

  it('reports a redirect to another host instead of following it', async () => {
    expect(output(await loopbackFetch.execute({ url: `${base}/away` }, ctx()))).toContain('redirects to https://other.example/x, a different host');
  });

  it('refuses private and loopback addresses by default, and non-http URLs', async () => {
    const fetch = createWebFetch();
    expect(output(await fetch.execute({ url: `${base}/page` }, ctx()))).toMatch(/error: .*127\.0\.0\.1 is not a public address/);
    expect(output(await fetch.execute({ url: 'http://localhost:1/' }, ctx()))).toMatch(/error: .*not a public address/);
    expect(output(await fetch.execute({ url: 'file:///etc/passwd' }, ctx()))).toMatch(/only http and https/);
    expect(output(await fetch.execute({ url: 'http://user:pw@example.com/' }, ctx()))).toMatch(/credentials/);
  });

  it('keys session approval by host', () => {
    expect(loopbackFetch.sessionAllowKey?.({ url: 'https://Docs.Example.com/a?b' })).toBe('docs.example.com');
  });
});

describe('isPublicAddress', () => {
  it.each(['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.20.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', 'nonsense'])('refuses %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });
  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])('allows %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe('htmlToText', () => {
  it('drops scripts and comments, decodes entities and keeps list structure', () => {
    expect(htmlToText('<!-- c --><ul><li>a &lt;b&gt;</li><li>&#x4e2d;&#25991;</li></ul>')).toBe('- a <b>\n- 中文');
  });
});
