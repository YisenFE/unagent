import { execFile } from 'node:child_process';

/**
 * git with no prompts and only the environment it needs: a clone that would
 * have to ask for a credential fails instead of hanging, and the daemon's
 * model API keys never reach git or a credential helper.
 */
const gitEnv = (): NodeJS.ProcessEnv => {
  const keep = ['PATH', 'HOME', 'USER', 'LANG', 'SSH_AUTH_SOCK', 'TMPDIR', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'];
  const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GCM_INTERACTIVE: 'never' };
  for (const key of keep) if (process.env[key] !== undefined) env[key] = process.env[key];
  return env;
};

export const git = (args: readonly string[], cwd?: string): Promise<string> => new Promise((resolve, reject) => {
  execFile('git', [...args], { cwd, env: gitEnv(), timeout: 180_000, maxBuffer: 4_000_000 }, (error, stdout, stderr) => {
    if (error === null) resolve(stdout.trim());
    else reject(new Error(`git ${args[0] ?? ''} failed: ${(stderr || error.message).trim().split('\n').slice(-3).join(' ')}`));
  });
});

/** https://, ssh (git@host:path) or file:// URLs only; never `ext::` or anything that looks like an option. */
export const checkGitUrl = (url: string): string => {
  if (/^(https:\/\/|ssh:\/\/|git@[\w.-]+:|file:\/\/)/.test(url) && !/\s/.test(url)) return url;
  throw new Error(`not a git URL this client clones: ${url}`);
};

/** Shallow clone of `url` at `ref` (branch or tag), then exactly `sha` if given; returns the commit checked out. */
export const cloneAt = async (url: string, dest: string, pin: { ref?: string; sha?: string } = {}): Promise<string> => {
  await git(['clone', '--quiet', '--depth', '1', ...(pin.ref === undefined ? [] : ['--branch', pin.ref]), '--', checkGitUrl(url), dest]);
  if (pin.sha !== undefined && pin.sha !== '') {
    if (!/^[0-9a-f]{7,40}$/i.test(pin.sha)) throw new Error(`invalid commit ${pin.sha}`);
    await git(['fetch', '--quiet', '--depth', '1', 'origin', pin.sha], dest);
    await git(['checkout', '--quiet', pin.sha], dest);
  }
  return git(['rev-parse', 'HEAD'], dest);
};
