/**
 * Codex-style task-shape router for the `auto` presentation. It deliberately
 * uses reusable intent features rather than model/repo/business names:
 * bounded reads stay native; mutations, commands, fan-out reduction and
 * ambiguous work keep the executable run_script surface.
 */

export type RoutePresentation = 'native' | 'code';

export interface TaskRoute {
  presentation: RoutePresentation;
  reason: string;
}

const STATE_CHANGE = /(修改|修复|编辑|写入|创建|删除|安装|部署|发布|提交|升级|迁移|重构|实现|添加|更新|运行|执行|构建|启动|停止)|(?:^|[\s,;.!?])(edit|fix|write|create|delete|install|deploy|publish|commit|upgrade|migrate|refactor|implement|change|update|add|remove|run|execute|build|start|stop)\b/i;
const COMMAND = /(运行|执行|跑一下|构建|测试|安装|启动|停止)|(\b(npm|pnpm|yarn|bun|node|deno|python|pip|cargo|go|make|docker|kubectl|git)\b.*\b(build|test|install|run|add|commit|push|checkout)?)|(\b(pnpm|npm|yarn|cargo|go|make|pytest|vitest|jest)\b)/i;
const READ = /(读|看一下|查看|显示|cat|read|show|view|open).*(文件|目录|路径|file|dir|path)?/i;
const SEARCH = /(搜索|查找|找一下|grep|glob|search|find|哪些|哪里|引用)/i;
const WEB = /(联网|网页|链接|url|website|web search|search the web|在线查)/i;
const EXPLAIN = /(为什么|怎么|如何|解释|说明|是什么|区别|原理|how|why|explain|what is|guide|tutorial)/i;
const DIRECT_WRITE = /(翻译|润色|改写|起草|文案|邮件|故事|诗歌|translate|polish|rewrite|draft|email|poem|story)/i;
const FANOUT = /(所有|全部|批量|逐个|遍历|扫描|统计|汇总|过滤|筛选|分析.*目录|every|all|batch|fan[ -]?out|scan|summari[sz]e|aggregate|filter)/i;
const FAILURE = /(报错|失败|修复.*(bug|错误)|error|fail|broken|doesn'?t work|not working)/i;
const LOCAL_PATH = /(?:^|[\s"'(])(?:\.{0,2}\/)?[\w.-]+\/[\w./-]+|[\w-]+\.(?:ts|tsx|js|mjs|json|md|toml|yml|yaml|py|go|rs|java)\b/;
const GREETING = /^(你好|您好|hi|hello|hey|谢谢|thanks?)[。.!！\s]*$/i;

const codeIf = (pattern: RegExp, intent: string, reason: string): TaskRoute | null =>
  pattern.test(intent) ? { presentation: 'code', reason } : null;

const codeRules: readonly ((intent: string) => TaskRoute | null)[] = [
  (i) => codeIf(FAILURE, i, 'failure remediation'),
  (i) => codeIf(STATE_CHANGE, i, 'state change or implementation'),
  (i) => codeIf(COMMAND, i, 'command or build/test chain'),
  (i) => codeIf(FANOUT, i, 'fan-out with reduction'),
];

const nativeSearch = (intent: string): TaskRoute | null =>
  SEARCH.test(intent) ? { presentation: 'native', reason: 'bounded repository search' } : null;

const nativeRead = (intent: string, localEvidence: boolean): TaskRoute | null => {
  if (localEvidence && READ.test(intent)) return { presentation: 'native', reason: 'bounded local read' };
  if (READ.test(intent)) return { presentation: 'native', reason: 'small direct read' };
  return null;
};

/** Routes one user request; ambiguous tasks conservatively keep executable capability. */
export const routeTask = (text: string): TaskRoute => {
  const intent = text.trim();
  if (intent === '') return { presentation: 'native', reason: 'empty turn' };
  if (GREETING.test(intent)) return { presentation: 'native', reason: 'conversation' };

  const localEvidence = LOCAL_PATH.test(intent);
  const explanationOnly = EXPLAIN.test(intent) && !STATE_CHANGE.test(intent);
  const directResponse = DIRECT_WRITE.test(intent) && !localEvidence;

  if (!explanationOnly) {
    for (const rule of codeRules) {
      const route = rule(intent);
      if (route !== null) return route;
    }
  }

  const search = nativeSearch(intent);
  if (search !== null) return search;
  const read = nativeRead(intent, localEvidence);
  if (read !== null) return read;
  if (WEB.test(intent)) return { presentation: 'native', reason: 'web research uses direct web tools' };
  if (explanationOnly || directResponse) return { presentation: 'native', reason: 'information-only answer' };

  return { presentation: 'code', reason: 'ambiguous task keeps executable surface' };
};
