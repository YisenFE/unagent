import type { CommandInfo, CommandResult, MenuView } from '@unagent/contracts';
import type { CommandRunner } from './commands.ts';
import { isOpenable, openInBrowser } from './open-url.ts';
import type { Style } from './style.ts';
import { sanitize } from './text.ts';

/** Wires the slash-command runner's side effects back onto the TUI app. */
export interface CommandRunnerDeps {
  style: Style;
  commands(): readonly CommandInfo[];
  runCommand(name: string, args: string): Promise<CommandResult>;
  print(line: string): void;
  exit(): void;
  showMenu(view: MenuView): void;
  refreshCommands(): Promise<void>;
}

/** Builds the runner: styled echoes/errors, menus, browser URLs and command refresh. */
export const createCommandRunner = (deps: CommandRunnerDeps): CommandRunner => {
  /** Opens a browser login page; a non-http(s) scheme is refused, an opener that fails prints the URL. */
  const openUrl = (url: string): void => {
    if (!isOpenable(url)) {
      deps.print(deps.style.red(`✗ refusing to open ${sanitize(url)}`));
      return;
    }
    deps.print(`${deps.style.dim('opening')} ${sanitize(url)}`);
    openInBrowser(url, (target) => deps.print(sanitize(target)));
  };
  return {
    commands: deps.commands,
    run: deps.runCommand,
    print: deps.print,
    exit: deps.exit,
    echo: (typed) => `${deps.style.magenta('❯')} ${deps.style.bold(sanitize(typed))}`,
    error: (message) => deps.style.red(`✗ ${message}`),
    sanitize,
    menu: deps.showMenu,
    openUrl,
    refreshCommands: deps.refreshCommands,
  };
};
