from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any, cast

from ._validation import strict_json_loads
from .client import BastionClient
from .errors import BastionError, ValidationError
from .types import AuthorizationRequest, ExecutionResultRequest, ExecutionStartRequest

MAX_INPUT_BYTES = 65_536


def main() -> None:
    try:
        parser = _parser()
        arguments = parser.parse_args()
        credential = _credential(arguments.credential_stdin)
        base_url = arguments.base_url or os.environ.get("BASTION_BASE_URL", "")
        if not base_url or not credential:
            raise ValidationError("Bastion connection configuration is required")
        with BastionClient(
            base_url=base_url,
            credential=credential,
            max_attempts=arguments.max_attempts,
            request_timeout=arguments.request_timeout,
            total_timeout=arguments.total_timeout,
        ) as client:
            result = _execute(client, arguments)
        sys.stdout.write(json.dumps(result, separators=(",", ":")) + "\n")
    except BastionError as error:
        sys.stderr.write(str(error) + "\n")
        raise SystemExit(1) from None


def _execute(client: BastionClient, arguments: argparse.Namespace) -> object:
    if arguments.command == "whoami":
        return client.whoami()
    if arguments.command == "authorize":
        item = _mutation_input(arguments.input)
        return client.authorize(
            cast(AuthorizationRequest, item["request"]),
            idempotency_key=item["idempotencyKey"],
        ).response
    if arguments.command == "approval-status":
        return client.get_approval_status(arguments.approval_request_id)
    if arguments.command == "approval-wait":
        return client.wait_for_approval(arguments.approval_request_id, max_wait=arguments.max_wait)
    if arguments.command == "execution-start":
        item = _mutation_input(arguments.input)
        return client.start_execution(
            cast(ExecutionStartRequest, item["request"]),
            idempotency_key=item["idempotencyKey"],
        ).response
    if arguments.command == "execution-result":
        item = _mutation_input(arguments.input)
        return client.report_execution_result(
            arguments.execution_id,
            cast(ExecutionResultRequest, item["request"]),
            idempotency_key=item["idempotencyKey"],
        ).response
    if arguments.command == "execution-status":
        return client.get_execution_status(arguments.execution_id)
    raise ValidationError("Unknown command")


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="bastion-agent-python")
    parser.add_argument("--base-url")
    parser.add_argument("--credential-stdin", action="store_true")
    parser.add_argument("--max-attempts", type=int, default=3)
    parser.add_argument("--request-timeout", type=float, default=10.0)
    parser.add_argument("--total-timeout", type=float, default=30.0)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("whoami")
    authorize = commands.add_parser("authorize")
    authorize.add_argument("--input", required=True)
    status = commands.add_parser("approval-status")
    status.add_argument("approval_request_id")
    wait = commands.add_parser("approval-wait")
    wait.add_argument("approval_request_id")
    wait.add_argument("--max-wait", required=True, type=float)
    start = commands.add_parser("execution-start")
    start.add_argument("--input", required=True)
    result = commands.add_parser("execution-result")
    result.add_argument("execution_id")
    result.add_argument("--input", required=True)
    execution_status = commands.add_parser("execution-status")
    execution_status.add_argument("execution_id")
    return parser


def _credential(from_stdin: bool) -> str:
    if from_stdin:
        return (
            _bounded_bytes(sys.stdin.buffer.read(MAX_INPUT_BYTES + 1))
            .decode("utf-8", errors="strict")
            .rstrip("\n")
        )
    return os.environ.get("BASTION_AGENT_CREDENTIAL", "")


def _mutation_input(path: str) -> dict[str, Any]:
    raw = (
        _bounded_bytes(sys.stdin.buffer.read(MAX_INPUT_BYTES + 1))
        if path == "-"
        else _bounded_bytes(Path(path).read_bytes())
    )
    try:
        value = strict_json_loads(raw)
    except (UnicodeDecodeError, ValidationError) as error:
        raise ValidationError("Input is not valid JSON") from error
    if (
        not isinstance(value, dict)
        or set(value) != {"idempotencyKey", "request"}
        or not isinstance(value["idempotencyKey"], str)
        or not isinstance(value["request"], dict)
    ):
        raise ValidationError("Invalid mutation input")
    return value


def _bounded_bytes(value: bytes) -> bytes:
    if len(value) > MAX_INPUT_BYTES:
        raise ValidationError("Input exceeds the CLI limit")
    return value


if __name__ == "__main__":
    main()
