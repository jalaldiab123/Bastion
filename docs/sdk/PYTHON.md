# Python SDK

`bastion-agent-sdk` supports CPython 3.11–3.14 and exports synchronous `BastionClient` and asynchronous `AsyncBastionClient` clients.

```python
with BastionClient(
    base_url=os.environ["BASTION_GATEWAY_URL"],
    credential=os.environ["BASTION_AGENT_CREDENTIAL"],
) as client:
    decision = client.authorize(
        {"action": "create", "attributes": {}, "schemaVersion": 1, "tool": "payments"},
        idempotency_key=durable_key,
    )
```

HTTPX granular timeouts, a monotonic total deadline, task cancellation for async callers, bounded
retries, and exponentially backed-off approval polling are supported. Redirects are disabled and
response bodies are streamed through a post-decompression size bound. Client representations
always redact the credential.
