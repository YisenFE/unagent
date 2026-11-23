import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const HOME_DIR_NAME = '.unAgent';

/** Per-user directory for settings, sessions and the daemon socket. `UNAGENT_HOME` overrides it. */
export const unagentHome = (env: NodeJS.ProcessEnv = process.env): string => resolve(env.UNAGENT_HOME ?? join(homedir(), HOME_DIR_NAME));

export const settingsPath = (home: string): string => join(home, 'settings.toml');

export const defaultSocketPath = (dataDir: string): string => join(dataDir, 'daemon.sock');
