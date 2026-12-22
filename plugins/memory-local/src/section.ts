import type { MemoryLocalConfig } from './config.ts';
import type { EntryStore } from './entry-store.ts';
import { deriveProject } from './project.ts';
import type { SafeFs } from './safe-fs.ts';
import { renderMemorySection } from './summary.ts';

export interface SectionDeps {
  fs: SafeFs;
  entries: EntryStore;
  config: MemoryLocalConfig;
}

export const buildMemorySection = async (deps: SectionDeps, cwd: string): Promise<string | null> => {
  if (deps.config.mode === 'off' || !deps.config.useMemories) return null;
  const project = await deriveProject(cwd);
  const [userSummary, projectSummary, allEntries] = await Promise.all([
    deps.fs.readText(['USER_SUMMARY.md']).catch(() => null),
    // Home, filesystem root, and temp are too broad to act as one project.
    // Their auto-generated summaries remain on disk for explicit retrieval but
    // do not enter the always-on prompt.
    project.broad ? Promise.resolve(null) : deps.fs.readText(['projects', project.projectKey, 'PROJECT_SUMMARY.md']).catch(() => null),
    deps.entries.list(),
  ]);
  const active = allEntries
    .filter((entry) => entry.status === 'active')
    .filter((entry) => entry.scope === 'user' || (!project.broad && entry.projectKey === project.projectKey))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return renderMemorySection({
    userSummary: userSummary?.trim() ? userSummary : null,
    projectSummary: projectSummary?.trim() ? projectSummary : null,
    projectName: project.projectName,
    entries: active,
    userMaxChars: deps.config.userMaxChars,
    projectMaxChars: deps.config.projectMaxChars,
    maxSectionChars: deps.config.maxSectionChars,
  });
};

export const safeMemorySection = async (deps: SectionDeps, cwd: string): Promise<string | null> => {
  try {
    return await buildMemorySection(deps, cwd);
  } catch {
    return null;
  }
};
