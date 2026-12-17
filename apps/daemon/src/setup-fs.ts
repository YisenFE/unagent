import { readFile } from 'node:fs/promises';
import { credentialFromTable, parseTomlRoot, tableAt } from './setup-draft.ts';

export const readSettingsText = async (file: string): Promise<string | null> => {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};

export const readExistingInlineKey = async (file: string): Promise<string | undefined> => {
  const text = await readSettingsText(file);
  if (text === null) return undefined;
  const root = parseTomlRoot(text, file);
  return credentialFromTable(
    tableAt(root, 'providers', 'setup') ?? tableAt(root, 'models', 'setup') ?? tableAt(root, 'model'),
  ).inline;
};
