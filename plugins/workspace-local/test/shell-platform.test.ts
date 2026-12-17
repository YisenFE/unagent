import { describe, expect, it } from 'vitest';
import { windowsPosixShellCandidates } from '../src/shell-platform.ts';

describe('windowsPosixShellCandidates', () => {
  it('excludes the WSL bash launcher stubs from PATH candidates', () => {
    const env: NodeJS.ProcessEnv = {
      SystemRoot: 'C:\\Windows',
      LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      PATH: ['C:\\Windows\\System32', 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps', 'C:\\tools\\git\\bin'].join(';'),
    };
    const candidates = windowsPosixShellCandidates(env).map((value) => value.toLowerCase());
    expect(candidates).not.toContain('c:/windows/system32/bash.exe');
    expect(candidates).not.toContain('c:/users/me/appdata/local/microsoft/windowsapps/bash.exe');
    // A real Git Bash on PATH remains a candidate.
    expect(candidates).toContain('c:/tools/git/bin/bash.exe');
  });
});
