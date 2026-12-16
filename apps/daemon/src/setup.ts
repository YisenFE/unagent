import type { SetupSaveResult, SetupStatusResult, SetupTestResult } from '@unagent/protocol';
import { saveSetupDraft, testSetupDraft } from './setup-actions.ts';
import { readSetupStatus, type SetupInitialState } from './setup-status.ts';

export type { SetupInitialState };
export { saveSetupDraft, testSetupDraft };
export { readSetupStatus };

export interface SetupController {
  status(): Promise<SetupStatusResult>;
  test(draft: unknown): Promise<SetupTestResult>;
  save(draft: unknown): Promise<SetupSaveResult>;
}

export const createSetupController = (file: string, initial?: SetupInitialState): SetupController => ({
  status: () => readSetupStatus(file, initial),
  test: (draft: unknown) => testSetupDraft(file, draft),
  save: (draft: unknown) => saveSetupDraft(file, draft),
});
