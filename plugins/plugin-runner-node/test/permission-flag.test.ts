import { describe, expect, it } from 'vitest';
import { permissionFlag } from '../src/runner.ts';

describe('permissionFlag', () => {
  it('uses the stable flag on Node 22.13+ and 23.5+', () => {
    expect(permissionFlag('22.13.0')).toBe('--permission');
    expect(permissionFlag('22.21.1')).toBe('--permission');
    expect(permissionFlag('23.5.0')).toBe('--permission');
    expect(permissionFlag('24.0.0')).toBe('--permission');
  });

  it('uses the experimental flag on earlier Node 22 and all Node 20', () => {
    expect(permissionFlag('22.12.0')).toBe('--experimental-permission');
    expect(permissionFlag('20.0.0')).toBe('--experimental-permission');
    expect(permissionFlag('20.20.2')).toBe('--experimental-permission');
  });

  it('returns null where the Permission Model does not exist', () => {
    expect(permissionFlag('18.20.8')).toBeNull();
  });
});
