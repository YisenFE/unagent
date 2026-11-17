import { HarnessError, SESSION_FORMAT_VERSION, type SessionId } from '@unagent/contracts';
import type { Scope } from '../host/scope.ts';
import { newSessionId } from '../ids.ts';
import { EventLog } from '../log/event-log.ts';
import { Session, type SessionConfig } from './session.ts';

export interface CreateSessionOptions {
  cwd: string;
  profile?: string;
}

export class SessionManager {
  private readonly profile: Scope;
  private readonly config: SessionConfig;
  private readonly now: () => number;
  protected readonly live = new Map<SessionId, Session>();

  constructor(profile: Scope, config: SessionConfig, now: () => number = Date.now) {
    this.profile = profile;
    this.config = config;
    this.now = now;
  }

  async create(options: CreateSessionOptions): Promise<Session> {
    const id = newSessionId();
    const store = this.profile.get('store');
    const handle = await store.create({ formatVersion: SESSION_FORMAT_VERSION, sessionId: id, createdAt: this.now() });
    const log = new EventLog(id, handle, [], this.now);
    const session = await this.start(id, log, options.cwd);
    await log.append({ type: 'session/created', profile: options.profile ?? 'default', cwd: options.cwd });
    return session;
  }

  get(id: SessionId): Session | undefined {
    const session = this.live.get(id);
    return session?.state === 'closed' ? undefined : session;
  }

  require(id: SessionId): Session {
    const session = this.get(id);
    if (session === undefined) throw new HarnessError('session_not_found', `session ${id} is not loaded`);
    return session;
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.live.values()].map((session) => session.close()));
    this.live.clear();
  }

  protected async start(id: SessionId, log: EventLog, cwd: string): Promise<Session> {
    const scope = this.profile.fork(id);
    const workspace = await scope.get('workspace').open(cwd);
    const session = new Session({ id, scope, log, cwd: workspace.root, workspace, config: this.config, now: this.now });
    this.live.set(id, session);
    return session;
  }
}
