import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { SafeFs } from './safe-fs.ts';

interface LockOwner { token: string; createdAt: string; leaseUntil: string; pid: number }

const readOwner = async (dir: string): Promise<LockOwner | null> => {
  try { return JSON.parse(await readFile(join(dir, 'owner.json'), 'utf8')) as LockOwner; }
  catch { return null; }
};

export const withFileLock = async <T>(fs: SafeFs, name: string, fn: () => Promise<T>, leaseMs = 30000): Promise<T> => {
  const dir = join(fs.root, 'locks', `${name.replace(/[^a-z0-9_-]/gi, '_')}.lock`);
  const token = randomBytes(12).toString('hex');
  const owner: LockOwner = { token, pid: process.pid, createdAt: new Date().toISOString(), leaseUntil: new Date(Date.now() + leaseMs).toISOString() };
  await mkdir(join(fs.root, 'locks'), { recursive: true });
  try {
    await mkdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const existing = await readOwner(dir);
    if (existing && Date.parse(existing.leaseUntil) >= Date.now()) throw new Error(`memory lock is held: ${name}`, { cause: error });
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
  }
  await fs.writeAtomic(['locks', `${name.replace(/[^a-z0-9_-]/gi, '_')}.lock`, 'owner.json'], `${JSON.stringify(owner, null, 2)}\n`);
  try {
    return await fn();
  } finally {
    const current = await readOwner(dir);
    if (current?.token === token) await rm(dir, { recursive: true, force: true });
  }
};
