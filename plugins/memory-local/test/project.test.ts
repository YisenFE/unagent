import { homedir, tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isBroadRoot, projectKeyForPath } from '../src/project.ts';

describe('project scope', () => {
  it('marks home, root, and temp as broad roots', () => {
    const home = resolve(homedir());
    const temp = resolve(tmpdir());
    expect(isBroadRoot(home, home, temp)).toBe(true);
    expect(isBroadRoot(resolve('/'), home, temp)).toBe(true);
    expect(isBroadRoot(temp, home, temp)).toBe(true);
  });

  it('does not mark a normal project directory as broad', () => {
    const home = resolve(homedir());
    const temp = resolve(tmpdir());
    expect(isBroadRoot(resolve('/data00/home/example/projects/unagent'), home, temp)).toBe(false);
  });

  it('hashes paths deterministically', () => {
    expect(projectKeyForPath('/tmp/project-a')).toBe(projectKeyForPath('/tmp/project-a'));
    expect(projectKeyForPath('/tmp/project-a')).not.toBe(projectKeyForPath('/tmp/project-b'));
  });
});
