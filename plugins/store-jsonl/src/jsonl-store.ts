import { createHash } from 'node:crypto';
import { mkdir, open, readdir, readFile, stat, truncate, writeFile, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import {
  HarnessError,
  asSessionId,
  type LoadedLog,
  type LogHeader,
  type SessionEvent,
  type SessionId,
  type SessionLogHandle,
  type SessionStore,
} from '@unagent/contracts';
import { parseLog } from './parse.ts';

const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const BLOB_LOCATOR = /^blob:([a-f0-9]{64})$/;
const LOG_FILE = 'events.jsonl';

/** Session ids reach the store from clients; reject anything that could escape the directory. */
const sessionDir = (root: string, sessionId: string): string => {
  if (!SESSION_ID.test(sessionId)) throw new HarnessError('session_not_found', `invalid session id "${sessionId}"`);
  return join(root, sessionId);
};

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
};

const encode = (records: readonly object[]): string => records.map((record) => `${JSON.stringify(record)}\n`).join('');

class JsonlLogHandle implements SessionLogHandle {
  private fd: FileHandle | undefined;
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  private get file(): string {
    return join(this.dir, LOG_FILE);
  }

  async load(): Promise<LoadedLog> {
    const buffer = await readFile(this.file);
    const parsed = parseLog(buffer, this.file);
    const droppedBytes = buffer.length - parsed.validBytes;
    if (droppedBytes > 0) await truncate(this.file, parsed.validBytes);
    return { header: parsed.header, events: parsed.events, droppedBytes };
  }

  async append(events: readonly SessionEvent[], options: { durable: boolean }): Promise<void> {
    this.fd ??= await open(this.file, 'a');
    await this.fd.write(encode(events));
    if (options.durable) await this.fd.sync();
  }

  async putBlob(text: string): Promise<string> {
    const hash = createHash('sha256').update(text).digest('hex');
    await mkdir(join(this.dir, 'blobs'), { recursive: true });
    await writeFile(join(this.dir, 'blobs', `${hash}.txt`), text);
    return `blob:${hash}`;
  }

  async getBlob(locator: string): Promise<string> {
    const match = BLOB_LOCATOR.exec(locator);
    if (match === null) throw new HarnessError('log_corrupt', `invalid blob locator "${locator}"`);
    return readFile(join(this.dir, 'blobs', `${match[1]}.txt`), 'utf8');
  }

  async close(): Promise<void> {
    await this.fd?.close();
    this.fd = undefined;
  }
}

export class JsonlSessionStore implements SessionStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async create(header: LogHeader): Promise<SessionLogHandle> {
    const dir = sessionDir(this.root, header.sessionId);
    await mkdir(dir, { recursive: true });
    const fd = await open(join(dir, LOG_FILE), 'wx');
    try {
      await fd.write(encode([header]));
      await fd.sync();
    } finally {
      await fd.close();
    }
    return new JsonlLogHandle(dir);
  }

  async open(sessionId: SessionId): Promise<SessionLogHandle> {
    const dir = sessionDir(this.root, sessionId);
    if (!(await exists(join(dir, LOG_FILE)))) throw new HarnessError('session_not_found', `session ${sessionId} does not exist`);
    return new JsonlLogHandle(dir);
  }

  async exists(sessionId: SessionId): Promise<boolean> {
    return SESSION_ID.test(sessionId) && exists(join(this.root, sessionId, LOG_FILE));
  }

  async list(): Promise<SessionId[]> {
    if (!(await exists(this.root))) return [];
    const entries = await readdir(this.root, { withFileTypes: true });
    const ids = entries.filter((entry) => entry.isDirectory() && SESSION_ID.test(entry.name)).map((entry) => entry.name);
    const present = await Promise.all(ids.map((id) => exists(join(this.root, id, LOG_FILE))));
    return ids.filter((_, index) => present[index]).map(asSessionId);
  }
}
