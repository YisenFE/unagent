import { resolve } from 'node:path';
import { configObject, configString, definePlugin } from '@unagent/contracts';
import { syncCommands } from './commands.ts';
import { PackageManager } from './manager.ts';
import { createPluginCommand } from './menus.ts';
import { createSkillTool, skillsSection } from './skills.ts';

export { PackageManager, type CatalogEntry } from './manager.ts';
export { parseFrontmatter } from './frontmatter.ts';
export { scanPackage, type Components, type PackageCommand, type Skill } from './scan.ts';
export { fillTemplate } from './commands.ts';

export interface PackagesLocalConfig {
  /** unAgent's home (~/.unAgent): installed.json, marketplaces/ and packages/ live under it. */
  home: string;
}

/**
 * Plugin packages from marketplaces, in Claude Code's format: `/plugin`
 * installs them at runtime; their skills reach the model through the skill
 * tool and a prompt section, their commands become /<package>:<command>.
 */
export const packagesLocal = definePlugin<PackagesLocalConfig>({
  name: 'packages-local',
  description: 'Installs plugin packages (skills, commands) from marketplaces at runtime.',
  inject: ['tools', 'commands'],
  resolveConfig(raw) {
    const config = configObject('packages-local', raw);
    return { home: resolve(configString('packages-local', config, 'home')) };
  },
  async apply(ctx, config) {
    const manager = new PackageManager(config.home);
    const commands = ctx.get('commands');
    const packageCommands = syncCommands(manager, commands);
    ctx.effect(() => ctx.get('tools').register(createSkillTool(manager)));
    ctx.effect(() => commands.register(createPluginCommand(manager)));
    ctx.section(() => skillsSection(manager));
    await packageCommands.sync();
    ctx.effect(() => manager.onChange(() => packageCommands.sync()));
    ctx.effect(() => packageCommands.dispose);
  },
});
