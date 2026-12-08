import { definePlugin, type JsonValue, type ToolDefinition } from '@unagent/contracts';

export const PLAN_STATUSES = ['pending', 'in_progress', 'completed'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];
export interface PlanStep {
  step: string;
  status: PlanStatus;
}

const MAX_STEPS = 50;
const MARK: Record<PlanStatus, string> = { pending: '[ ]', in_progress: '[~]', completed: '[x]' };

const failed = (message: string) => ({ status: 'error' as const, code: 'failed' as const, message });

/** The plan as checklist lines, e.g. "[x] read the code". */
export const renderPlan = (steps: readonly PlanStep[]): string => steps.map((item) => `${MARK[item.status]} ${item.step}`).join('\n');

/**
 * One agent's own checklist. The whole plan is sent each time and replaces
 * the previous one; it lives only in the call's result in the log, so it
 * survives resume and costs nothing outside the conversation. For work shared
 * with other agents, the team board (task_add) is the place.
 */
export const updatePlanTool: ToolDefinition = {
  name: 'update_plan',
  description: [
    'Use this checklist only for non-trivial work with several distinct steps (typically three or more): multi-file or cross-package changes, an investigate-then-edit-then-verify flow, or risky/long tasks where a visible plan helps the user follow progress.',
    'Do not create a plan for simple questions, research, explanations, or a small one-file edit you can finish in a couple of tool calls; do that work directly. A plan is a working checklist for complex tasks, not a required opening ritual for every request.',
    'Send the whole plan each time; it replaces the previous one. Keep at most one step in_progress and mark steps completed as you finish them.',
    'For work shared with other agents use the team board (task_add) instead.',
  ].join(' '),
  input: {
    type: 'object',
    properties: {
      explanation: { type: 'string', description: 'Optional: why the plan changed.' },
      plan: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_STEPS,
        items: {
          type: 'object',
          properties: { step: { type: 'string', minLength: 1 }, status: { type: 'string', enum: [...PLAN_STATUSES] } },
          required: ['step', 'status'],
          additionalProperties: false,
        },
      },
    },
    required: ['plan'],
    additionalProperties: false,
  },
  annotations: { readOnly: true },
  async execute(input) {
    const { plan, explanation } = input as unknown as { plan: PlanStep[]; explanation?: string };
    const active = plan.filter((item) => item.status === 'in_progress').length;
    if (active > 1) return failed(`${active} steps are in_progress; keep at most one`);
    const done = plan.filter((item) => item.status === 'completed').length;
    const output: JsonValue = {
      plan: plan.map((item) => ({ step: item.step, status: item.status })),
      ...(explanation === undefined ? {} : { explanation }),
      summary: `${done}/${plan.length} done`,
    };
    return { status: 'ok', output };
  },
};

export const toolsPlan = definePlugin<undefined>({
  name: 'tools-plan',
  description: 'update_plan: a per-agent checklist kept in the conversation.',
  inject: ['tools'],
  resolveConfig: () => undefined,
  apply(ctx) {
    ctx.effect(() => ctx.get('tools').register(updatePlanTool));
  },
});
