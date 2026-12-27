import { MAX_ACTIVE_POLICY_VERSIONS, POLICY_ENGINE_VERSION } from './limits.js';
import { validatePolicyDocument, validateTrustedPolicyInput } from './schema.js';
import type {
  ActivePolicyVersion,
  MatchedPolicyRule,
  PolicyCondition,
  PolicyEffect,
  PolicyEvaluationResult,
  PolicyScalar,
} from './types.js';
import { PolicyValidationError } from './canonical.js';

const EFFECT_WEIGHT: Readonly<Record<PolicyEffect, number>> = {
  allow: 1,
  approval_required: 2,
  deny: 3,
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const POLICY_KEY_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])$/u;

function ownPath(attributes: Readonly<Record<string, unknown>>, path: string) {
  const segments = path.split('.').slice(1);
  let value: unknown = attributes;
  for (const segment of segments) {
    if (
      typeof value !== 'object' ||
      value === null ||
      Array.isArray(value) ||
      !Object.prototype.hasOwnProperty.call(value, segment)
    ) {
      return Object.freeze({ exists: false as const });
    }
    value = Reflect.get(value, segment);
  }
  return Object.freeze({ exists: true as const, value });
}

function sameScalarType(left: unknown, right: PolicyScalar): boolean {
  return left === null || right === null
    ? left === null && right === null
    : typeof left === typeof right;
}

function isScalarArray(
  value: PolicyScalar | readonly PolicyScalar[] | undefined,
): value is readonly PolicyScalar[] {
  return Array.isArray(value);
}

function conditionMatches(
  attributes: Readonly<Record<string, unknown>>,
  condition: PolicyCondition,
): boolean {
  const resolved = ownPath(attributes, condition.path);
  if (condition.operator === 'exists') return resolved.exists;
  if (condition.operator === 'not_exists') return !resolved.exists;
  if (!resolved.exists) return false;
  if (condition.operator === 'integer' || condition.operator === 'not_integer') {
    const isInteger = typeof resolved.value === 'number' && Number.isInteger(resolved.value);
    return condition.operator === 'integer' ? isInteger : !isInteger;
  }
  const right = condition.value;
  if (condition.operator === 'in' || condition.operator === 'not_in') {
    if (!isScalarArray(right)) return false;
    const member = right.some(
      (candidate) => sameScalarType(resolved.value, candidate) && resolved.value === candidate,
    );
    return condition.operator === 'in' ? member : !member;
  }
  if (
    condition.operator === 'lt' ||
    condition.operator === 'lte' ||
    condition.operator === 'gt' ||
    condition.operator === 'gte'
  ) {
    if (typeof resolved.value !== 'number' || typeof right !== 'number') return false;
    if (!Number.isFinite(resolved.value) || !Number.isFinite(right)) return false;
    if (condition.operator === 'lt') return resolved.value < right;
    if (condition.operator === 'lte') return resolved.value <= right;
    if (condition.operator === 'gt') return resolved.value > right;
    return resolved.value >= right;
  }
  if (isScalarArray(right) || right === undefined || !sameScalarType(resolved.value, right)) {
    return false;
  }
  return condition.operator === 'eq' ? resolved.value === right : resolved.value !== right;
}

function compareEvidence(left: MatchedPolicyRule, right: MatchedPolicyRule): number {
  const compareAscii = (first: string, second: string): number =>
    first < second ? -1 : first > second ? 1 : 0;
  return (
    compareAscii(left.policyKey, right.policyKey) ||
    left.policyVersion - right.policyVersion ||
    compareAscii(left.ruleKey, right.ruleKey) ||
    compareAscii(left.policyId, right.policyId)
  );
}

export function evaluatePolicyVersions(
  rawInput: unknown,
  versions: readonly ActivePolicyVersion[],
): PolicyEvaluationResult {
  const input = validateTrustedPolicyInput(rawInput);
  if (input === null || versions.length > MAX_ACTIVE_POLICY_VERSIONS) {
    throw new PolicyValidationError('invalid_evaluation_input');
  }
  const matched: MatchedPolicyRule[] = [];
  const versionKeys = new Set<string>();
  for (const version of versions) {
    if (
      version.organizationId !== input.organizationId ||
      version.environmentId !== input.environmentId
    ) {
      continue;
    }
    if (
      !Number.isSafeInteger(version.versionNumber) ||
      version.versionNumber < 1 ||
      !UUID_PATTERN.test(version.policyId) ||
      version.policyKey.length < 3 ||
      version.policyKey.length > 63 ||
      !POLICY_KEY_PATTERN.test(version.policyKey)
    ) {
      throw new PolicyValidationError('invalid_active_policy_identity');
    }
    const versionKey = `${version.policyId}:${version.versionNumber}`;
    if (versionKeys.has(versionKey)) {
      throw new PolicyValidationError('duplicate_active_policy_version');
    }
    versionKeys.add(versionKey);
    const validated = validatePolicyDocument(version.document);
    if (!validated.success) throw new PolicyValidationError('invalid_active_policy');
    for (const rule of validated.data.rules) {
      const agentMatches =
        !rule.match.agentIds?.length || rule.match.agentIds.includes(input.agentId);
      const resourceMatches =
        !rule.match.resourceTypes?.length ||
        (input.resourceType !== undefined && rule.match.resourceTypes.includes(input.resourceType));
      if (
        !agentMatches ||
        !resourceMatches ||
        !rule.match.tools.includes(input.tool) ||
        !rule.match.actions.includes(input.action) ||
        !rule.conditions.every((condition) => conditionMatches(input.attributes, condition))
      ) {
        continue;
      }
      matched.push(
        Object.freeze({
          effect: rule.effect,
          policyId: version.policyId,
          policyKey: version.policyKey,
          policyVersion: version.versionNumber,
          reasonCode: rule.reasonCode,
          ruleKey: rule.key,
        }),
      );
    }
  }
  matched.sort(compareEvidence);
  if (matched.length === 0) {
    return Object.freeze({
      defaulted: true,
      effect: 'deny',
      engineVersion: POLICY_ENGINE_VERSION,
      matchedRules: Object.freeze([]),
      reasonCode: 'NO_MATCHING_RULE',
      schemaVersion: 1,
    });
  }
  const effect = matched.reduce<PolicyEffect>(
    (winner, item) => (EFFECT_WEIGHT[item.effect] > EFFECT_WEIGHT[winner] ? item.effect : winner),
    'allow',
  );
  const reasonCode = matched.find((item) => item.effect === effect)?.reasonCode;
  if (reasonCode === undefined) throw new PolicyValidationError('invalid_evaluation_result');
  return Object.freeze({
    defaulted: false,
    effect,
    engineVersion: POLICY_ENGINE_VERSION,
    matchedRules: Object.freeze(matched),
    reasonCode,
    schemaVersion: 1,
  });
}
