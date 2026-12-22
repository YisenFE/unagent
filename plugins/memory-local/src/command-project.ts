import type { CommandContext } from '@unagent/contracts';
import { basename, resolve } from 'node:path';
import { deriveProject, projectKeyForPath, type ProjectScope } from './project.ts';
import { cwdFromEvents } from './transcript.ts';

export const commandCwd = (ctx: CommandContext): string => cwdFromEvents(ctx.session.events()) ?? process.cwd();

export const commandProject = async (ctx: CommandContext): Promise<{ cwd: string; project: ProjectScope }> => {
  const cwd = commandCwd(ctx);
  try {
    return { cwd, project: await deriveProject(cwd) };
  } catch {
    const canonical = resolve(cwd);
    return {
      cwd,
      project: {
        cwd: canonical,
        root: canonical,
        projectKey: projectKeyForPath(canonical),
        projectName: basename(canonical),
        isGit: false,
        kind: 'directory',
        broad: false,
      },
    };
  }
};
