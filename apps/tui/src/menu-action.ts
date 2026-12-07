import type { CommandInfo } from '@unagent/contracts';
import type { CommandMenu } from './commands.ts';
import type { MenuAction } from './input.ts';
import type { LineEditor } from './line-editor.ts';

export interface ApplyMenuActionDeps {
  menu: CommandMenu;
  editor: LineEditor;
  items: CommandInfo[];
  submit(text: string): void;
  refresh(): void;
}

/** Applies slash-menu completion or runs the selected command. */
export const applyMenuAction = (action: MenuAction, deps: ApplyMenuActionDeps): void => {
  const { menu, editor, items } = deps;
  const outcome = menu.act(action, editor.text, items);
  if (outcome.type === 'complete') {
    editor.clear();
    editor.insert(outcome.text);
    // Enter/Tab selected this row: from here the input shows the chip, not the raw "/name".
    menu.confirmed = outcome.name;
  } else if (outcome.type === 'run') {
    // Settings/actions (/model, /approval, /exit, …): selection runs the command, it does not fill the input.
    menu.confirmed = undefined;
    editor.clear();
    deps.submit(`/${outcome.name}`);
  }
  deps.refresh();
};
