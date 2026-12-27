# bastion-agent-sdk

Private pre-release typed Python SDK for Bastion's agent API. The SDK records governance lifecycle
calls; it does not execute customer tools and never retries customer-owned callbacks. See
`docs/sdk/PYTHON.md` in the Bastion repository.

Start with the [SDK quickstart](../../docs/sdk/QUICKSTART.md): agent-scoped `BastionClient`
issues a single-use execution authorization, and a separate trusted `BastionExecutorClient`
(executor-scoped credential, never exposed to the agent runtime) redeems the exact parameters
and completes it. Simulated reference flow only; no real money moves.
