/**
 * The models an agent step can run on, and how a step says which.
 *
 * Each agent step chooses its own model and how hard it thinks, so a workflow
 * can put a cheap model on the steps that sort and look up, and a stronger one
 * on the steps a person signs off on. Pure, so the editor, the publish check
 * and the worker read a step's choice the same way.
 *
 * What a model costs is in packages/mcp-server/src/agent/pricing.ts.
 */

export type ModelProvider = 'claude' | 'gemini';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export const EFFORT_LABEL: Record<Effort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Maximum',
};

export interface WorkflowModel {
  /** The id sent to the provider. */
  id: string;
  provider: ModelProvider;
  label: string;
  /** What to use it for, in a line. */
  use: string;
  /** Whether a step can set how hard it thinks. */
  effort: boolean;
  /** Whether the provider re-runs a request this model declines on another model. */
  refusalFallback: boolean;
}

/** Cheapest first within each provider. */
export const WORKFLOW_MODELS: readonly WorkflowModel[] = [
  {
    id: 'claude-haiku-5-5',
    provider: 'claude',
    label: 'Claude Haiku 5.5',
    use: 'The cheapest and fastest. Sorting, matching and short lookups with a few tools.',
    effort: true,
    refusalFallback: false,
  },
  {
    id: 'claude-sonnet-5-5',
    provider: 'claude',
    label: 'Claude Sonnet 5.5',
    use: 'Everyday agent work: reading records across several tools and proposing routine changes.',
    effort: true,
    refusalFallback: true,
  },
  {
    id: 'claude-opus-5-5',
    provider: 'claude',
    label: 'Claude Opus 5.5',
    use: 'Work that takes judgement: explaining breaks, testing covenants, anything hard to spell out in advance.',
    effort: true,
    refusalFallback: true,
  },
  {
    id: 'claude-fable-5-2',
    provider: 'claude',
    label: 'Claude Fable 5.2',
    use: 'The most capable and the most expensive. Keep it for the steps the others get wrong.',
    effort: true,
    refusalFallback: true,
  },
  {
    id: 'gemini-3.8-flash',
    provider: 'gemini',
    label: 'Gemini 3.8 Flash',
    use: 'A fast, low-cost model for briefs and reports that propose nothing.',
    effort: false,
    refusalFallback: false,
  },
];

export function workflowModel(id: unknown): WorkflowModel | null {
  const wanted = typeof id === 'string' ? id.trim() : '';
  return wanted ? WORKFLOW_MODELS.find((model) => model.id === wanted) || null : null;
}

/**
 * Whether a request to this model may ask for a fallback when it is declined.
 * A model set on the worker may not be in the list, so the name decides: no
 * Haiku model has a fallback, and asking for one is an error on some.
 */
export function refusalFallback(id: string): boolean {
  const known = workflowModel(id);
  return known ? known.refusalFallback : id.startsWith('claude-') && !id.startsWith('claude-haiku');
}

export interface StepModel {
  provider: ModelProvider;
  /** The model the step names. Null runs the worker's default for the provider. */
  model: string | null;
  /** How hard the step thinks. Null uses the worker's default. Always null where the model takes no effort. */
  effort: Effort | null;
}

function effortOf(value: unknown): Effort | null {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (EFFORTS as readonly string[]).includes(text) ? (text as Effort) : null;
}

/**
 * The model an agent step runs on, from its settings. A step that names a
 * model runs on that model's provider, whatever its provider setting says; a
 * step that names none keeps its provider and runs the worker's default.
 */
export function stepModel(config: Record<string, unknown>): StepModel {
  const named = typeof config.model === 'string' ? config.model.trim() : '';
  const known = workflowModel(named);
  const provider: ModelProvider = known ? known.provider : config.provider === 'gemini' ? 'gemini' : 'claude';
  const takesEffort = known ? known.effort : provider === 'claude';
  return { provider, model: named || null, effort: takesEffort ? effortOf(config.effort) : null };
}

/** What is wrong with a step's model settings. Empty when they can be published. */
export function modelProblems(config: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const provider = config.provider;
  if (provider !== undefined && provider !== null && provider !== '' && provider !== 'claude' && provider !== 'gemini') {
    problems.push(`"${String(provider)}" is not a model provider. Use claude or gemini.`);
  }
  const named = typeof config.model === 'string' ? config.model.trim() : config.model === undefined || config.model === null ? '' : String(config.model);
  if (named && !workflowModel(named)) {
    problems.push(`"${named}" is not a model this step can run on. Choose one of: ${WORKFLOW_MODELS.map((model) => model.id).join(', ')}, or leave it blank for the worker's default.`);
  }
  const effort = config.effort;
  if (effort !== undefined && effort !== null && effort !== '' && !effortOf(effort)) {
    problems.push(`"${String(effort)}" is not a thinking effort. Use ${EFFORTS.join(', ')}, or leave it blank.`);
  }
  return problems;
}
