# ADR 0006: Pure, Versioned, Limited Policy Engine

- **Status:** Accepted for planning
- **Date:** 2026-07-10

## Context

Authorization must be predictable, explainable, testable, and safe against customer-supplied executable content. General-purpose policy/expression systems add semantics and attack surface not needed for the invoice MVP.

## Decision

Implement `packages/policy-engine` as a pure TypeScript package accepting validated context and immutable policy versions and returning result/evidence. It has no database/network/filesystem/clock/randomness. Language v1 includes only documented effects/operators, exact typed field paths/targets, bounded non-empty `all` conditions, and strict no-coercion semantics.

After validation/applicability filtering, matched effects resolve `deny` > `require_approval` > `allow`; no match is deny. Record language/engine versions and matched immutable policy versions. Never support JavaScript, SQL, regex, templates, dynamic functions, or executable customer code.

## Consequences

The package is straightforward to property-test and run consistently, and conservative precedence resolves conflicts. Expressiveness is intentionally limited and may create more policies or default denials. Orchestration must correctly validate/canonicalize and supply explicit context; purity alone does not prevent applicability bugs.

## Alternatives considered

- **OPA/Rego, Cedar, CEL:** mature/capable but add language/runtime/operational surface beyond initial needs; reconsider only with concrete requirements and migration analysis.
- **JSON Logic/custom arbitrary AST:** more expressive but greater ambiguity/complexity.
- **JavaScript callbacks or SQL predicates:** rejected because customer executable/query code violates the security model.
- **Database-resident evaluator:** couples semantics to I/O/storage and weakens isolated determinism testing.

## Follow-up

Implement only after canonical types, complexity limits, and money semantics are accepted. Add truth-table, property, fuzz, permutation, and static-boundary tests before gateway integration.
