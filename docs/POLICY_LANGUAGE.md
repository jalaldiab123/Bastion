# Policy Language

**Status:** Phase 4 language version 1

## Security invariants

- The engine is pure: no database, network, filesystem, clock, randomness, environment, or global state.
- Customer documents are declarative JSON. JavaScript, SQL, regular expressions, templates, functions, and executable extensions are forbidden.
- Invalid documents and invalid evaluation inputs fail closed. There is no type coercion.
- Matched effects resolve `deny` > `approval_required` > `allow`; no match is default deny.
- Organization and environment scope are trusted inputs supplied by the server, never policy authority supplied by a browser or agent.

## Version 1 document

```json
{
  "schemaVersion": 1,
  "rules": [
    {
      "key": "high-value-payment",
      "description": "Synthetic example only",
      "effect": "approval_required",
      "reasonCode": "HIGH_VALUE_PAYMENT",
      "match": {
        "tools": ["invoice_payment"],
        "actions": ["create"],
        "agentIds": ["00000000-0000-4000-8000-000000000001"],
        "resourceTypes": ["invoice"]
      },
      "conditions": [
        { "path": "attributes.currency", "operator": "eq", "value": "USD" },
        { "path": "attributes.amount", "operator": "gte", "value": 1000 }
      ]
    }
  ]
}
```

Rules match an exact tool and action, optional exact resource type, optional exact agent ID, and all conditions. An empty condition list deliberately means the bounded target match is sufficient. Arrays preserve author order for their meaning and canonical representation; result evidence is sorted independently by stable ASCII fields.

## Effects and operators

Effects are `allow`, `approval_required`, and `deny`. `approval_required` is only a simulation result in Phase 4; no approval record or workflow is created.

| Operator                 | Semantics                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------- |
| `eq`, `neq`              | Strict same-type scalar equality/inequality; missing never matches.                             |
| `in`, `not_in`           | Strict membership/non-membership in a non-empty homogeneous scalar list; missing never matches. |
| `lt`, `lte`, `gt`, `gte` | Finite numeric comparison only.                                                                 |
| `exists`, `not_exists`   | Tests own-property presence; no value operand.                                                  |

Strings, booleans, finite safe numbers, and `null` are scalars. There is no Unicode normalization, locale comparison, date parsing, currency conversion, truthiness, or implicit numeric conversion. Paths start with `attributes.` and contain only bounded identifier segments. Prototype-sensitive segments, array indices, getters, and inherited properties are inaccessible.

The previously planned string operators `contains`, `starts_with`, and `ends_with` are not in language v1. Adding them requires a new reviewed language version rather than silently changing v1.

## Bounds

- document: 32 KiB canonical and submitted JSON;
- active policy versions per simulation: 32;
- rules per document: 32;
- conditions per rule: 16;
- target/comparison list entries: 32;
- simulation attributes: 16 KiB, depth 8, 128 properties, arrays of 32 scalar entries;
- path: 128 characters and at most 8 segments after `attributes`;
- strings: 256 characters; identifiers and reason codes: 64 characters.

Duplicate JSON keys, duplicate rule keys, duplicate list values, dangerous property names, unknown fields, mixed comparison arrays, non-finite/unsafe numbers, and oversized/deep inputs are rejected.

## Canonicalization and evidence

Validated objects are serialized with recursively ASCII-sorted object keys and preserved array order, then hashed with SHA-256. SHA-256 is used for integrity of public policy content, not password hashing. Published versions store the normalized document and 32-byte digest and are immutable through all services.

Evaluation returns the effect, stable reason code, schema/engine versions, default-deny flag, and bounded matched rule references. It never returns arbitrary action attributes or policy descriptions. Candidate ordering cannot change the result or evidence order.

## Persistence and simulation boundary

Policies are organization/environment owned and have stable keys. Creation makes draft version 1. Draft saves validate, canonicalize, hash, and increment an optimistic revision. Publishing makes the draft immutable and activates it atomically. Later drafts copy the active version; a prior published version may be reactivated. Archiving excludes a policy from simulation without deleting history.

The Phase 4 simulator accepts only an authenticated human session with a fresh tenant membership and permission. It reads active, published versions for one active organization/environment/agent and performs no decision, approval, runtime audit, execution, or tool call.
