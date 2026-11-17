import { HarnessError, type ToolDefinition, type ToolRegistry } from '@unagent/contracts';

const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

export const createToolRegistry = (): ToolRegistry => {
  const tools = new Map<string, ToolDefinition>();
  return {
    register(tool) {
      if (!TOOL_NAME.test(tool.name)) throw new HarnessError('config_invalid', `invalid tool name "${tool.name}"`);
      if (tools.has(tool.name)) throw new HarnessError('plugin_duplicate_service', `tool "${tool.name}" is already registered`);
      tools.set(tool.name, tool);
      return () => {
        if (tools.get(tool.name) === tool) tools.delete(tool.name);
      };
    },
    get: (name) => tools.get(name),
    list: () => [...tools.values()],
  };
};
