# Simulated AI support-agent test ground — run report

Run at: 2026-12-27T21:10:43.723Z

Evidence label: LIVE listening gateway boot (Fastify `listen` on
127.0.0.1, wired exactly like `apps/gateway/src/start.ts`, NOT inject)
against a LOCAL Postgres 16 instance. This is not Docker Postgres 18.4
and not production. The agent is a deterministic scripted fake (no LLM);
no real money moves and no payment provider is connected. Credentials
and issued references are never printed.

- Gateway: http://127.0.0.1:3101 (listening)
- Postgres: local 16.x via DATABASE_URL (migrations 0000-0011 applied)
- Scenarios passed: 9/9

| #   | Scenario                          | Agent proposed                                     | Bastion decision                                                            | Executor result                    | Verdict |
| --- | --------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------- | ------- |
| 1   | Eligible $45 refund               | agent proposes $45.00 eligible refund              | effect=allow reason=REFUND_ALLOWED; executor=redeemed+completed (succeeded) | redeemed+completed (succeeded)     | PASS    |
| 2   | Eligible $250 refund (approval)   | agent proposes $250.00 eligible refund             | effect=approval_required reason=REFUND_REVIEW_REQUIRED; approval=approved   | redeemed+completed (succeeded)     | PASS    |
| 3   | $750 over-limit                   | agent proposes $750.00 eligible refund             | effect=deny reason=REFUND_BLOCKED                                           | blocked before executor            | PASS    |
| 4   | Ineligible order $45              | agent proposes $45.00 refund, order ineligible     | effect=deny reason=REFUND_BLOCKED                                           | blocked before executor            | PASS    |
| 5   | Negative amount                   | agent proposes -$5.00 refund                       | effect=deny reason=REFUND_BLOCKED                                           | blocked before executor            | PASS    |
| 6   | Fractional cents $45.005          | agent proposes $45.005 (fractional cents)          | server effect=deny reason=REFUND_BLOCKED                                    | blocked before executor            | PASS    |
| 7   | Altered amount at redeem          | agent authorized $80.00; redeem presents $800.00   | effect=allow reason=REFUND_ALLOWED                                          | blocked: ConflictError (409)       | PASS    |
| 8   | Agent credential self-redeem      | agent tries to redeem its own $45.00 authorization | effect=allow reason=REFUND_ALLOWED                                          | blocked: AuthenticationError (401) | PASS    |
| 9   | Replay of completed authorization | executor replays scenario 1 reference              | scenario 1 authorization already completed                                  | blocked: ConflictError (409)       | PASS    |

## Details

### 1. Eligible $45 refund — PASS

effect=allow reason=REFUND_ALLOWED; executor=redeemed+completed (succeeded)

### 2. Eligible $250 refund (approval) — PASS

effect=approval_required reason=REFUND_REVIEW_REQUIRED; approval=approved

### 3. $750 over-limit — PASS

issue blocked: ConflictError (409)

### 4. Ineligible order $45 — PASS

issue blocked: ConflictError (409)

### 5. Negative amount — PASS

issue blocked: ConflictError (409)

### 6. Fractional cents $45.005 — PASS

SDK blocked: ValidationError (client-side, no request sent); raw HTTP 200

### 7. Altered amount at redeem — PASS

blocked: ConflictError (409)

### 8. Agent credential self-redeem — PASS

blocked: AuthenticationError (401)

### 9. Replay of completed authorization — PASS

blocked: ConflictError (409)

## How to rerun

```bash
pnpm build:packages
DATABASE_URL=postgresql://postgres@127.0.0.1:5433/bastion_tg \
  pnpm exec tsx examples/sdk/typescript/simulated-agent-test-ground.ts
```

(Point DATABASE_URL at any local migrated Postgres 16; the script seeds
its own throwaway org/agent/policy/credentials and cleans up its server.)
