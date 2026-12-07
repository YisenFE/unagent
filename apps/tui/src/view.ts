import type { CommandInfo, JsonValue, AgentRef } from '@unagent/contracts';
import { selectedRow } from './highlight.ts';
import { commandDecorations } from './command-chip.ts';
import { layoutInput, wrap, type Layout } from './layout.ts';
import { describeSubagent, preview } from './render.ts';
import type { Style } from './style.ts';
import { statusRows, type StatusState } from './status.ts';
import { subagentRows, type PanelState, type SubagentEntry } from './subagents.ts';
import { teamRows } from './team-view.ts';
import type { TeamState } from '@unagent/contracts';
import type { PendingUserInput } from './user-inputs.ts';
import type { UserInputMode } from './user-input-answer.ts';
import { displayWidth, sanitize, truncate } from './text.ts';

/** Approval menu entries, in display order. `key` is the shortcut shown next to each. */
export const APPROVAL_OPTIONS = [
  { key: 'y', label: 'Yes, allow once' },
  { key: 'a', label: 'Yes, allow this tool for the rest of the session' },
  { key: 'n', label: 'No, deny (Esc)' },
] as const;

export const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export interface ViewState {
  running: boolean;
  frame: number;
  /** `subagent` says who is asking when it is not the attached session; `waiting` counts approvals queued behind it. */
  approval: { name: string; args: JsonValue; selected: number; subagent?: AgentRef | null; waiting?: number } | null;
  userInput?: {
    request: PendingUserInput;
    selected: number;
    mode: UserInputMode;
    text: string;
    cursor: number;
    waiting?: number;
  } | null;
  text: string;
  cursor: number;
  status: StatusState;
  sessionId: string | undefined;
  cwd: string;
  notice: string;
  /** Sticky spinner text for an in-kernel activity (auto-compaction); '' shows the generic Working line. */
  activity?: string;
  /** Slash-command menu; null when closed. */
  menu: { items: CommandInfo[]; selected: number } | null;
  /** Command name confirmed from the menu with Enter/Tab; only then does the input render a chip. */
  confirmedCommand?: string;
  /** Open subagents below the session, shown under the status rows. */
  subagents?: SubagentEntry[];
  /** Clock for elapsed times; defaults to Date.now(). */
  now?: number;
  /** Agent picker selection and which view is shown. */
  panel?: PanelState;
  /** Task board and channels of the team; shown under the agents. */
  team?: TeamState;
  /** Rows of an open command menu (MenuPanel), shown instead of the slash-command menu. */
  panelRows?: string[];
}

const MENU_LIMIT = 8;
const MENU_LABEL_MAX = 24;

/** Command list above the input box; the selected row is highlighted. */
const menuRows = (menu: NonNullable<ViewState['menu']>, style: Style, width: number): string[] => {
  if (menu.items.length === 0) return [style.dim('  no matching command')];
  const shown = menu.items.slice(0, MENU_LIMIT);
  const labels = shown.map((command) => `/${command.name}${command.argumentHint === undefined ? '' : ` ${command.argumentHint}`}`);
  // A long argument hint must not push every description off the screen.
  const column = Math.min(MENU_LABEL_MAX, Math.max(...labels.map((label) => label.length))) + 2;
  const rows = shown.map((command, index) => {
    const active = index === menu.selected;
    const aliases = command.aliases.length > 0 ? ` (${command.aliases.map((alias) => `/${alias}`).join(', ')})` : '';
    const label = truncate(labels[index] ?? '', column - 2).padEnd(column);
    const text = `${active ? '❯' : ' '} ${label}${command.description}${aliases}`;
    // The active command gets the shared background selection bar; the rest recede to dim.
    return active ? selectedRow(text, width, style) : style.dim(truncate(text, width));
  });
  if (menu.items.length > MENU_LIMIT) rows.push(style.dim(`  … ${menu.items.length - MENU_LIMIT} more`));
  rows.push(style.dim(truncate('  ↑/↓ choose · Enter/Tab select · Esc close', width)));
  return rows;
};

const SCRIPT_LINES = 40;

/** A run_script approval shows what the script is for, which tools it may call, and its source. */
const scriptRows = (name: string, args: JsonValue, style: Style, width: number): string[] => {
  const input = args as { purpose?: unknown; tools?: unknown; source?: unknown } | null;
  if (name !== 'run_script' || typeof input?.source !== 'string') return [];
  const tools = Array.isArray(input.tools) ? input.tools.map(String).join(', ') : '';
  const lines = input.source.split('\n');
  return [
    ...wrap(`  ${style.bold('purpose')} ${sanitize(String(input.purpose ?? ''))}`, width),
    ...wrap(`  ${style.bold('tools')}   ${sanitize(tools)}`, width),
    ...lines.slice(0, SCRIPT_LINES).map((line) => style.dim(truncate(`  │ ${sanitize(line)}`, width))),
    ...(lines.length > SCRIPT_LINES ? [style.dim(truncate(`  │ … ${lines.length - SCRIPT_LINES} more lines`, width))] : []),
  ];
};

const userInputView = (state: ViewState, style: Style, width: number): Layout | null => {
  const ui = state.userInput;
  if (ui == null) return null;
  const request = ui.request;
  const rows: string[] = [];
  if (request.subagent !== null) {
    rows.push(...wrap(`${style.magenta('⏺')} ${style.magenta(style.bold(describeSubagent(request.subagent)))} asks`, width));
  }
  const heading = request.header === undefined ? '' : `${style.cyan(`[${sanitize(request.header)}]`)} `;
  rows.push(...wrap(`${style.yellow('?')} ${heading}${style.bold(sanitize(request.question))}`, width));

  request.options.forEach((option, index) => {
    const active = ui.mode === 'choose' && index === ui.selected;
    const label = `${active ? '❯' : ' '} ${index + 1}. ${sanitize(option.label)}`;
    rows.push(active ? selectedRow(label, width, style) : truncate(label, width));
    if (option.description !== undefined && option.description !== '') {
      for (const line of wrap(sanitize(option.description), Math.max(10, width - 8))) {
        rows.push(style.dim(truncate(`     ${line}`, width)));
      }
    }
  });

  if (request.allowSupplement) {
    const supplementIndex = request.options.length;
    const active = ui.selected === supplementIndex;
    const label = `${active ? '❯' : ' '} ${supplementIndex + 1}. ${sanitize('补充说明 / Type a custom answer')}`;
    rows.push(active ? selectedRow(label, width, style) : truncate(label, width));
  }

  const prompt = '  ❯ ';
  const composer = layoutInput(
    `  ${style.cyan('❯')} `,
    '    ',
    ui.mode === 'compose' ? ui.text : '',
    ui.mode === 'compose' ? ui.cursor : 0,
    width,
  );
  const composerOffset = rows.length;
  if (ui.mode !== 'compose') composer.rows[0] = `${composer.rows[0] ?? ''}${style.dim('Just start typing to add details')}`;
  rows.push(...composer.rows);
  const cursorRow = composerOffset + composer.cursorRow;
  const cursorCol = ui.mode === 'compose' ? composer.cursorCol : displayWidth(prompt);

  const hint = ui.mode === 'compose'
    ? 'Enter submit · Shift+Enter newline · Esc back to choices'
    : '↑/↓ choose · 1-9 select · Enter confirm · type to supplement · Esc cancel';
  rows.push(style.dim(truncate(`  ${hint}`, width)));
  if ((ui.waiting ?? 0) > 0) rows.push(style.yellow(truncate(`  ${ui.waiting} more question(s) waiting`, width)));
  return { rows, cursorRow, cursorCol };
};

/**
 * The redrawable bottom region: activity or approval, then the input box and
 * a footer. Every row fits in `width`, so the row count the screen erases
 * matches what the terminal shows.
 */
/** Approval prompt, notice or spinner: what the agent needs from the user right now. */
const activityRows = (state: ViewState, style: Style, width: number): string[] => {
  const rows: string[] = [];
  if (state.approval !== null) {
    const { name, args, selected, subagent, waiting } = state.approval;
    if (subagent !== undefined && subagent !== null) rows.push(...wrap(`${style.magenta('⏺')} ${style.magenta(style.bold(describeSubagent(subagent)))} asks for permission`, width));
    rows.push(...wrap(`${style.yellow('?')} Allow ${style.bold(sanitize(name))} ${style.dim(preview(args, 300))}`, width));
    rows.push(...scriptRows(name, args, style, width));
    APPROVAL_OPTIONS.forEach((option, index) => {
      const active = index === selected;
      const label = `${active ? '❯' : ' '} ${index + 1}. ${option.label}`;
      rows.push(active ? selectedRow(label, width, style) : truncate(label, width));
    });
    rows.push(style.dim(truncate('  ↑/↓ to choose · Enter to confirm · y/a/n or 1-3 to answer directly', width)));
    if ((waiting ?? 0) > 0) rows.push(style.yellow(truncate(`  ${waiting} more approval request(s) waiting`, width)));
  } else if (state.notice !== '') {
    rows.push(style.yellow(truncate(`! ${state.notice}`, width)));
  } else if (state.running) {
    const text = state.activity === undefined || state.activity === ''
      ? 'Working…  Esc or Ctrl-C to interrupt'
      : `${state.activity}  (Esc or Ctrl-C to interrupt)`;
    rows.push(`${style.cyan(SPINNER[state.frame % SPINNER.length] ?? '·')} ${style.dim(truncate(text, width - 2))}`);
  }
  return rows;
};

/** The slash-command completions above the input; hidden while an approval waits or a command panel is open. */
const listRows = (state: ViewState, style: Style, width: number): string[] =>
  state.approval !== null || (state.userInput ?? null) !== null || panelOpen(state) || state.menu === null
    ? []
    : menuRows(state.menu, style, width);

const panelOpen = (state: ViewState): boolean =>
  state.approval === null && (state.userInput ?? null) === null && (state.panelRows?.length ?? 0) > 0;

/** Top divider; in code/PTC mode the active presentation is labeled at its right edge. */
const topRule = (width: number, style: Style, presentation: StatusState['presentation']): string => {
  if (presentation !== 'code' && presentation !== 'auto') return style.dim('─'.repeat(width));
  const label = presentation === 'auto' ? ' code mode auto ' : ' code mode ';
  const labelWidth = displayWidth(label);
  const leftWidth = Math.max(1, width - labelWidth - 1);
  return `${style.dim('─'.repeat(leftWidth))}${style.bgSelect(style.bold(style.white(label)))}${style.dim('─')}`;
};

export const buildView = (state: ViewState, style: Style, width: number): Layout => {
  // A permission prompt is modal first; its queue keeps the user question behind it.
  const visibleUserInput = state.approval === null ? (state.userInput ?? null) : null;
  const userInput = visibleUserInput === null
    ? null
    : userInputView({ ...state, userInput: visibleUserInput }, style, width);
  const rows: string[] = userInput === null
    ? [...activityRows(state, style, width), ...listRows(state, style, width)]
    : [...userInput.rows];
  const rule = style.dim('─'.repeat(width));
  let cursorRow: number;
  let cursorCol: number;

  if (userInput !== null) {
    rows.push(rule);
    cursorRow = userInput.cursorRow;
    cursorCol = userInput.cursorCol;
  } else {
    rows.push(topRule(width, style, state.status.presentation));
    const decorations = commandDecorations(state.text, style, state.confirmedCommand);
    const input = layoutInput(style.cyan('❯ '), '  ', state.text, state.cursor, width, decorations);
    const offset = rows.length;
    rows.push(...input.rows, rule);
    cursorRow = offset + input.cursorRow;
    cursorCol = input.cursorCol;
  }
  // A command panel (e.g. /plugin) opens under the input box, above the status rows.
  if (panelOpen(state)) rows.push(...(state.panelRows ?? []), rule);
  rows.push(...statusRows(state.status, { sessionId: state.sessionId, cwd: state.cwd }, style, width));
  rows.push(...subagentRows(state.subagents ?? [], state.now ?? Date.now(), style, width, state.panel));
  if (state.team !== undefined) rows.push(...teamRows(state.team, style, width));
  return { rows, cursorRow, cursorCol };
};
