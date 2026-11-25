import { definePlugin } from '@unagent/contracts';
import { FS_TOOLS } from './tools.ts';

export { FS_TOOLS, editFileTool, globTool, listDirTool, grepTool, readFileTool, writeFileTool } from './tools.ts';

export const toolsFs = definePlugin<undefined>({
  name: 'tools-fs',
  inject: ['tools'],
  resolveConfig: () => undefined,
  apply(ctx) {
    for (const tool of FS_TOOLS) ctx.effect(() => ctx.get('tools').register(tool));
  },
});
