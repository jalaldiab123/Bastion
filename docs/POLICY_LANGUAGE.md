# Policy Language

**Status:** MVP design specification; implementation pending  
**Design goal:** A deterministic, deliberately limited declarative language

## Invariants

- The evaluator is a pure function of validated request context, validated policy versions, and an explicit engine/language version.
- It performs no database, network, filesystem, clock, randomness, environment, or global-state access.
- It never evaluates JavaScript, SQL, regular expressions, templates, shell commands, user-defined functions, or other executable customer content.
- It never silently coerces types. Invalid definitions or request values are rejected before evaluation and authorization fails closed.
- Applicable matched effects resolve as `deny` > `require_approval` > `allow`; no match is default `deny`.

## Conceptual model

A policy has stable administrative identity and immutable versions. The data layer filters enabled versions by exact tenant and target applicability. The pure engine receives only validated candidates and independently evaluates their target/conditions defensively.

Conceptual policy version:

```json
{
  "language_version": "1",
  "effect": "deny",
  "target": {
    "environment_id": "env_sandbox",
    "agent_id": "agent_invoice_demo",
    "tool": "invoice_payment.simulate",
    "action": "create"
  },
  "conditions": {
    "all": [
      { "field": "action.currency", "operator": "eq", "value": "USD" },
      { "field": "action.amount_minor", "operator": "gte", "value": 1000000 }
    ]
  }
}
```

IDs above are illustrative. Administrators do not supply an organization target in the expression as authority; the trusted organization scope is assigned and enforced by the server.

## Effects

- `allow`: action may proceed only if no matched higher-precedence policy exists.
- `deny`: terminal automatic denial and highest precedence.
- `require_approval`: return wire decision `approval_required` and create/bind a review request unless a deny also matched.

Effect names intentionally differ at the engine (`require_approval`) and API result (`approval_required`); adapters must map explicitly and exhaustively.

## Targets and applicability

An enabled policy version is applicable only when all configured targets exactly match the trusted request context:

- `organization_id` (always server-owned and required outside the expression);
- `environment_id`;
- `agent_id`;
- `tool` (case-sensitive normalized identifier);
- `action` (case-sensitive normalized identifier).

The first MVP should require all four explicit target fields rather than introduce wildcards prematurely. Broader scopes, if later needed, require explicit typed semantics and conflict analysis. Unknown/unauthorized target values never match and therefore default deny.

## Conditions

Version 1 supports `all` groups only: every condition in the non-empty list must match. This deliberately avoids undocumented boolean nesting. A future `any`/`not` design would require language-version change, complexity bounds, tests, and an ADR.

Fields are selected by a validated dotted path from an allowlist/schema (for example `action.vendor_id`). Paths cannot address prototypes, methods, array indices, dynamic keys, or arbitrary object traversal. Maximum policy count, condition count, path length, string length, and collection length will be defined at implementation.

## Types

Supported comparable values are JSON strings, booleans, finite safe integers, and arrays of homogeneous scalar values where an operator permits them. `null`, objects as comparison values, mixed arrays, floating-point money, NaN, infinities, and implicit date/currency conversion are not supported.

Money should be represented in integer minor units together with an explicit ISO 4217 currency after API design confirmation. Demo USD thresholds then become 100,000 and 1,000,000 minor units. Dates are normalized ISO `YYYY-MM-DD` strings and only equality/membership/string operations apply in v1; chronological comparison is not inferred from strings.

Missing is distinct from `null` and from an empty value. Because request schemas should reject unsupported `null`, `exists` primarily tests optional-field presence.

## Operators

| Operator      | Left operand                       | Right operand                    | Exact semantics                                                                                     |
| ------------- | ---------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------- |
| `eq`          | scalar                             | same-type scalar                 | strict value equality                                                                               |
| `neq`         | scalar                             | same-type scalar                 | strict inequality; a missing field does **not** match                                               |
| `in`          | scalar                             | non-empty same-type scalar array | right array contains the left value by strict equality                                              |
| `not_in`      | scalar                             | non-empty same-type scalar array | present left value is absent from right array; missing does **not** match                           |
| `gt`          | finite safe integer                | finite safe integer              | left > right                                                                                        |
| `gte`         | finite safe integer                | finite safe integer              | left >= right                                                                                       |
| `lt`          | finite safe integer                | finite safe integer              | left < right                                                                                        |
| `lte`         | finite safe integer                | finite safe integer              | left <= right                                                                                       |
| `contains`    | string or homogeneous scalar array | same-type string/scalar          | string contains substring by exact code-point sequence, or array contains scalar by strict equality |
| `starts_with` | string                             | string                           | left begins with right by exact code-point sequence                                                 |
| `ends_with`   | string                             | string                           | left ends with right by exact code-point sequence                                                   |
| `exists`      | any field path                     | boolean                          | `true`: path is present; `false`: path is absent; comparison does not inspect truthiness            |

Strings are case-sensitive and Unicode-preserving after the request/schema's single documented normalization pass. Locale-aware comparison and normalization inside the engine are forbidden. Empty right strings for `contains`, `starts_with`, and `ends_with` should be rejected as unhelpful/overbroad. Ordering comparisons on strings are invalid.

For every operator except `exists`, a missing field returns `false`. A type mismatch is a policy/request validation error, not a match and not a coercion. Orchestration treats evaluator errors as authorization failure and never as allow.

## Deterministic evaluation algorithm

1. Validate language version, policy structure, targets, condition bounds, field allowlist, operator, and operand types.
2. Validate and normalize the request using a versioned schema before it reaches the engine.
3. Receive enabled candidates already scoped by trusted organization context, then filter exact environment, agent, tool, and action targets.
4. Evaluate each applicable policy's `all` conditions using the operator table.
5. Collect all matched policy/version IDs and effects. Sort evidence by stable policy ID/version only for reproducible output, never to determine precedence.
6. If any matched effect is `deny`, result is `deny`.
7. Otherwise, if any is `require_approval`, result is `approval_required`.
8. Otherwise, if any is `allow`, result is `allow`.
9. Otherwise, result is default `deny`.

The output includes result, reason code, matched version references/effects, language version, and engine version. It must not include secrets or arbitrarily copy action values.

## Validation and failure semantics

Policy definitions are validated on draft/save and again when published/loaded. Published versions are immutable and content-digested. Invalid versions cannot be enabled. If storage nevertheless returns an invalid policy, or evaluator limits/errors occur, orchestration fails closed and emits a safe operational/audit signal.

Request validation precedes policy lookup. The request schema rejects unknown fields where feasible, unknown tools/actions, invalid identifier formats, excessive values/collections, unsafe numbers, malformed currencies/dates, and nesting outside the action schema. Only canonical validated fields contribute to the versioned request digest.

## Invoice-payment demo policies

Fixtures define exact synthetic approved/blocked vendor IDs and permitted/prohibited ISO country codes. An explicit deny policy covers any tool/action other than the registered demo target at the gateway/applicability layer; unknown targets default deny even without such a rule.

Representative policy set for USD + `sandbox` + authorized demo target:

| Priority outcome     | Conditions (conceptual)                                                                  | Effect             |
| -------------------- | ---------------------------------------------------------------------------------------- | ------------------ |
| Block high amount    | `currency eq USD` and `amount_minor gte 1000000`                                         | `deny`             |
| Block vendor         | `vendor_id in [synthetic blocked IDs]`                                                   | `deny`             |
| Block country        | `destination_country in [synthetic prohibited codes]`                                    | `deny`             |
| Review middle amount | approved vendor, permitted country, `amount_minor gte 100000`, `amount_minor lt 1000000` | `require_approval` |
| Allow low amount     | approved vendor, permitted country, `amount_minor lt 100000`                             | `allow`            |

All cases also require `sandbox`, the registered agent, `invoice_payment.simulate`, and `create` through the target. No-match, non-USD, missing classification, unauthorized target, invalid request, or engine failure denies by default. A blocked vendor or country wins even if an amount rule would allow/approve.

## Examples of boundary behavior

- USD 999.99 (`99999` minor units), approved vendor/permitted country → `allow`.
- USD 1,000.00 (`100000`) through USD 9,999.99 (`999999`) → `approval_required` if no deny matches.
- USD 10,000.00 (`1000000`) or greater → `deny`.
- `amount_minor` as string `"100000"` → validation failure; no coercion.
- Missing vendor status policy/match → default `deny`.
- Both allow and require-approval match → `approval_required`.
- Deny plus any other matched effect → `deny`.

## Versioning and change control

Language semantics change only through a new `language_version`; old versions remain evaluable for decision evidence until retention allows removal. Engine releases are separately versioned. Editing creates a new policy version, preserving author, time, normalized document, and digest. Activation is an audited administrative operation.

Before implementation, resolve public canonical JSON/digest rules, final amount representation, condition complexity limits, policy target breadth, policy-change behavior for pending approvals, and whether rejected invalid requests receive a persisted decision or only a closed error plus audit event.
