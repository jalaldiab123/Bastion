# TypeScript SDK

`@bastion/sdk` targets server-side Node.js 24.17+ in the Node 24 line. It exports `BastionClient`, typed request/response models, the shared error hierarchy, and idempotency helpers.

```ts
import { BastionClient } from '@bastion/sdk';

const client = new BastionClient({
  baseUrl: process.env.BASTION_GATEWAY_URL!,
  credential: process.env.BASTION_AGENT_CREDENTIAL!,
});
const decision = await client.authorize(
  { action: 'create', attributes: {}, schemaVersion: 1, tool: 'payments' },
  { idempotencyKey: durableKey },
);
```

`AbortSignal`, per-request timeout, total timeout, bounded retries, and exponentially backed-off
`waitForApproval` polling are supported. Redirects are never followed. Browser runtimes are
rejected. An optional `userAgentSuffix` accepts only a bounded token, and the optional logger
receives sanitized attempt/category/status events—never credentials, keys, URLs, or bodies.
