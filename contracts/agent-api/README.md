# Bastion agent API contract

`openapi.json` is the versioned, public server-to-server contract consumed by the TypeScript and Python SDKs. `fixtures/agent-api.json` contains synthetic cross-language compatibility fixtures. It contains no credential or production data.

The gateway implementation remains authoritative for runtime behavior. Contract tests fail if the checked-in contract or either SDK drifts from those handlers.
