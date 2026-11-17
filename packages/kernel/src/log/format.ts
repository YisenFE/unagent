import { HarnessError, SESSION_FORMAT_VERSION, type LoadedLog } from '@unagent/contracts';

/** One step vN -> vN+1. Migrations return new events and never touch committed files. */
export interface Migration {
  from: number;
  migrate(log: LoadedLog): LoadedLog;
}

/** Ordered by `from`. Empty while only v1 exists. */
const MIGRATIONS: readonly Migration[] = [];

export const upgradeLog = (log: LoadedLog, migrations: readonly Migration[] = MIGRATIONS): LoadedLog => {
  let current = log;
  if (current.header.formatVersion > SESSION_FORMAT_VERSION) {
    throw new HarnessError(
      'log_version_unsupported',
      `session ${current.header.sessionId} uses format v${current.header.formatVersion}; this build reads up to v${SESSION_FORMAT_VERSION}`,
    );
  }
  while (current.header.formatVersion < SESSION_FORMAT_VERSION) {
    const step = migrations.find((migration) => migration.from === current.header.formatVersion);
    if (step === undefined) {
      throw new HarnessError('log_version_unsupported', `no migration from format v${current.header.formatVersion}`);
    }
    current = step.migrate(current);
  }
  return current;
};
