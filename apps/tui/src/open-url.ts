import { spawn } from 'node:child_process';

/** Only http(s) goes to the OS: the URL comes from a server, and handing any scheme over lets it launch something else. */
export const isOpenable = (url: string): boolean => /^https?:\/\//i.test(url);

/** Hands a URL to the platform's browser; `fallback` prints it when there is no opener. */
export const openInBrowser = (url: string, fallback: (url: string) => void): void => {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => fallback(url));
  child.unref();
};
