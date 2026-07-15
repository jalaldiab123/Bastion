import {
  GOVERNED_LIFECYCLE_STATES,
  HISTORY_DEFAULT_RANGE_DAYS,
  HISTORY_MAX_RANGE_DAYS,
  historyCursorSchema,
  type AuthorizationDecisionEffect,
  type GovernedLifecycleState,
} from '@bastion/shared';
import type { HistoryApprovalState, HistoryExecutionState, HistoryFilters } from '@bastion/db';

type SearchValue = string | readonly string[] | undefined;
type SearchQuery = Readonly<Record<string, SearchValue>>;

function single(value: SearchValue): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function boundedIdentifier(value: SearchValue): string | undefined {
  const parsed = single(value);
  return parsed !== undefined && /^[a-z][a-z0-9._-]{0,63}$/u.test(parsed) ? parsed : undefined;
}

function uuid(value: SearchValue): string | undefined {
  const parsed = single(value);
  return parsed !== undefined &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(parsed)
    ? parsed.toLowerCase()
    : undefined;
}

function date(value: SearchValue): Date | undefined {
  const parsed = single(value);
  if (parsed === undefined || parsed.length > 40) return undefined;
  const result = new Date(parsed);
  return Number.isFinite(result.getTime()) ? result : undefined;
}

function oneOf<T extends string>(value: SearchValue, choices: readonly T[]): T | undefined {
  const parsed = single(value);
  return parsed !== undefined && (choices as readonly string[]).includes(parsed)
    ? (parsed as T)
    : undefined;
}

export function parseHistoryFilters(query: SearchQuery, currentTime = new Date()): HistoryFilters {
  const maximumStart = new Date(
    currentTime.getTime() - HISTORY_MAX_RANGE_DAYS * 24 * 60 * 60 * 1_000,
  );
  let end = date(query.end) ?? currentTime;
  if (end > currentTime) end = currentTime;
  let start =
    date(query.start) ??
    new Date(end.getTime() - HISTORY_DEFAULT_RANGE_DAYS * 24 * 60 * 60 * 1_000);
  if (start < maximumStart) start = maximumStart;
  if (start > end) {
    start = new Date(end.getTime() - HISTORY_DEFAULT_RANGE_DAYS * 24 * 60 * 60 * 1_000);
  }
  const cursorValue = single(query.cursor);
  const cursor =
    cursorValue === undefined ? undefined : historyCursorSchema.safeParse(cursorValue).data;
  const incident = oneOf(query.incidentLinked, ['true', 'false'] as const);
  const action = boundedIdentifier(query.action);
  const agentId = uuid(query.agentId);
  const approvalState = oneOf(query.approvalState, [
    'none',
    'unavailable',
    'pending',
    'approved',
    'rejected',
    'expired',
  ] as const);
  const authorizationEffect = oneOf(query.effect, ['allow', 'deny', 'approval_required'] as const);
  const environmentId = uuid(query.environmentId);
  const executionOutcome = oneOf(query.executionOutcome, [
    'none',
    'started',
    'succeeded',
    'failed',
  ] as const);
  const lifecycleState = oneOf(query.lifecycleState, GOVERNED_LIFECYCLE_STATES);
  const policyId = uuid(query.policyId);
  const tool = boundedIdentifier(query.tool);
  return {
    ...(action === undefined ? {} : { action }),
    ...(agentId === undefined ? {} : { agentId }),
    ...(approvalState === undefined
      ? {}
      : { approvalState: approvalState as HistoryApprovalState }),
    ...(authorizationEffect === undefined
      ? {}
      : { authorizationEffect: authorizationEffect as AuthorizationDecisionEffect }),
    ...(cursor === undefined ? {} : { cursor }),
    end,
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(executionOutcome === undefined
      ? {}
      : { executionOutcome: executionOutcome as HistoryExecutionState }),
    ...(incident === undefined ? {} : { incidentLinked: incident === 'true' }),
    ...(lifecycleState === undefined
      ? {}
      : { lifecycleState: lifecycleState as GovernedLifecycleState }),
    ...(policyId === undefined ? {} : { policyId }),
    start,
    ...(tool === undefined ? {} : { tool }),
  };
}
