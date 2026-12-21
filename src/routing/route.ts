import {
  type GatewayConfig,
  type Task,
  TASKS,
} from '../config/gateway-config.js';
import { GatewayError } from '../openai/errors.js';

export const AUTO = 'auto';

/**
 * Where a call goes: the models to try, best first. The first is the
 * primary; the rest are its fallbacks (step 6).
 */
export interface Route {
  /** The kind of work, for `auto` calls. Null when the app named a model. */
  task: Task | null;
  candidates: string[];
}

/**
 * The routing rules, as a pure function of the request and the policy file.
 *
 * - `model: "auto"`: the task comes from X-Gateway-Task, else the feature's
 *   usual task, else the default. The task's list is the route.
 * - A named model: that model, then its own fallbacks. Apps that pin a
 *   model keep it; routing never overrides an explicit choice.
 */
export function route(
  config: GatewayConfig,
  input: { model: string; taskHeader?: string; feature: string },
): Route {
  if (input.model !== AUTO) {
    const entry = config.models[input.model];
    if (!entry) {
      throw new GatewayError(
        404,
        'not_found_error',
        `Model '${input.model}' is not available on this gateway`,
        'model_not_found',
      );
    }
    return {
      task: null,
      candidates: unique([input.model, ...entry.fallbacks]),
    };
  }

  const routing = config.routing;
  if (!routing) {
    throw new GatewayError(
      400,
      'invalid_request_error',
      "This gateway has no routing rules: name a model instead of 'auto'",
      'routing_not_configured',
    );
  }
  const task =
    parseTask(input.taskHeader) ??
    routing.taskByFeature[input.feature] ??
    routing.defaultTask;
  return { task, candidates: [...routing.tasks[task]] };
}

/**
 * The route one step cheaper, for a budget at its cap. For `auto` calls that
 * is the next task down (hard work runs as standard, standard as simple);
 * for named models, the catalog's `downgradeTo`. At the bottom there is
 * nothing cheaper and the route stays as it is.
 */
export function downgrade(config: GatewayConfig, current: Route): Route {
  if (current.task !== null && config.routing) {
    const lower = TASKS[TASKS.indexOf(current.task) - 1];
    if (!lower) return current;
    return { task: lower, candidates: [...config.routing.tasks[lower]] };
  }
  const primary = current.candidates[0]!;
  const cheaper = config.models[primary]?.downgradeTo;
  if (!cheaper) return current;
  const entry = config.models[cheaper]!;
  return { task: null, candidates: unique([cheaper, ...entry.fallbacks]) };
}

function parseTask(header: string | undefined): Task | undefined {
  if (header === undefined || header === '') return undefined;
  const task = header.trim().toLowerCase();
  if ((TASKS as readonly string[]).includes(task)) return task as Task;
  throw new GatewayError(
    400,
    'invalid_request_error',
    `Invalid X-Gateway-Task '${header}': use ${TASKS.join(', ')}`,
    'invalid_task',
  );
}

function unique(models: string[]): string[] {
  return [...new Set(models)];
}
