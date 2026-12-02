import { describe, expect, it } from 'vitest';
import { routeTask } from '../src/scripts/route.ts';

describe('routeTask', () => {
  it('keeps bounded reads and repository searches native', () => {
    expect(routeTask('读一下 packages/kernel/src/session/session.ts').presentation).toBe('native');
    expect(routeTask('看看 README.md 里怎么配置').presentation).toBe('native');
    expect(routeTask('在 src 里搜索 run_script 的引用').presentation).toBe('native');
  });

  it('routes mutations, commands and fan-out reduction to code', () => {
    expect(routeTask('把这个函数重构一下并补上测试').presentation).toBe('code');
    expect(routeTask('运行 pnpm test 并修复报错').presentation).toBe('code');
    expect(routeTask('扫描所有插件并汇总它们的工具名').presentation).toBe('code');
    expect(routeTask('fix the failing CI build').presentation).toBe('code');
  });

  it('keeps explanation and conversation native', () => {
    expect(routeTask('run_script 和 PTC 模式有什么区别？').presentation).toBe('native');
    expect(routeTask('你好').presentation).toBe('native');
  });

  it('defaults ambiguous work to code so executable capability is preserved', () => {
    expect(routeTask('那个东西再处理一下').presentation).toBe('code');
  });
});
