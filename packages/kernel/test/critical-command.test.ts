import { describe, expect, it } from 'vitest';
import { criticalGuardForCommand } from '../src/tools/critical-command.ts';

const CWD = '/data00/home/ryan/projects/unagent';
const HOME = '/home/ryan';
const guard = (command: string) => criticalGuardForCommand(command, { cwd: CWD, home: HOME });

describe('criticalGuardForCommand', () => {
  it('flags the filesystem root, root globs and top-level system directories', () => {
    expect(guard('rm -rf /')?.kind).toBe('critical-removal');
    expect(guard('rm -rf /*')?.kind).toBe('critical-removal');
    expect(guard('sudo rm -rf /etc')?.kind).toBe('critical-removal');
    expect(guard('rm -rf /usr')?.kind).toBe('critical-removal');
    expect(guard('rmdir /data')?.kind).toBe('critical-removal');
  });

  it('flags the home directory and its globs and variables', () => {
    expect(guard('rm -rf ~')?.kind).toBe('critical-removal');
    expect(guard('rm -rf $HOME')?.kind).toBe('critical-removal');
    expect(guard('rm -rf ~/*')?.kind).toBe('critical-removal');
    expect(guard('rm -rf ${HOME}')?.kind).toBe('critical-removal');
  });

  it('flags the working directory and its ancestors', () => {
    expect(guard('rm -rf .')?.kind).toBe('critical-removal');
    expect(guard('rm -rf ..')?.kind).toBe('critical-removal');
    expect(guard('rm -rf ../..')?.kind).toBe('critical-removal');
    expect(guard('cd / && rm -rf etc')?.kind).toBe('critical-removal');
  });

  it('does not flag ordinary workspace and temp targets', () => {
    expect(guard('rm -rf node_modules')).toBeNull();
    expect(guard('rm -rf /tmp/build-123')).toBeNull();
    expect(guard('rm file.txt')).toBeNull();
    expect(guard('rm -rf ./dist')).toBeNull();
  });

  it('reports unresolvable expansions as untraceable', () => {
    expect(guard('rm -rf $UNKNOWN_DIR')?.kind).toBe('untraceable-command');
    expect(guard('rm -rf $(pwd)/x')?.kind).toBe('untraceable-command');
  });

  it('resolves simple assignments earlier in the command', () => {
    expect(guard('DIR=/tmp/x; rm -rf $DIR')).toBeNull();
    expect(guard('DIR=/; rm -rf $DIR')?.kind).toBe('critical-removal');
  });

  it('does not treat unrelated commands mentioning rm as removals', () => {
    expect(guard('echo rm -rf /')).toBeNull();
    expect(guard('ls -la /')).toBeNull();
  });

  it('reports recognized targets', () => {
    const result = guard('rm -rf /etc /tmp/x');
    expect(result?.kind).toBe('critical-removal');
    expect(result?.targets).toContain('/etc');
  });
});
