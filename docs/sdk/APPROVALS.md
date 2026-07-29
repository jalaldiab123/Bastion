# Approval polling

An `approval_required` decision includes an approval request ID. Poll that exact request with the same agent identity or use the bounded `waitForApproval`/`wait_for_approval` helper with a caller-supplied maximum wait.

Pending is not permission to execute. Only a currently valid approved state can make an eligible execution start available. Rejected and expired states are terminal. Approval is workflow state, not an execution permit.

Polling uses bounded exponential backoff with jitter. Individual `429` responses expose a bounded
`Retry-After` through `RateLimitError`; the helper does not hide rate limiting indefinitely.
