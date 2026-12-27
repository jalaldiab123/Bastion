from __future__ import annotations

import json
import math
import re
from typing import Any, TypeVar
from uuid import UUID

from .errors import UnsupportedSchemaVersionError, ValidationError

T = TypeVar("T")
IDENTIFIER = re.compile(r"^[a-z][a-z0-9._:-]{0,127}$")
IDEMPOTENCY_KEY = re.compile(r"^[A-Za-z0-9._:-]{16,128}$")
RESULT_CODE = re.compile(r"^[A-Z][A-Z0-9_]{2,63}$")
EXECUTION_REFERENCE = re.compile(r"^[A-Za-z0-9_-]{32,256}$")
CANONICAL_REQUEST_DIGEST = re.compile(r"^[a-f0-9]{64}$")
DANGEROUS_KEYS = {"__proto__", "constructor", "prototype"}


def strict_json_loads(body: bytes) -> Any:
    if len(body) > 1_048_576:
        raise ValidationError("Response body exceeds the SDK limit")
    try:
        text = body.decode("utf-8", errors="strict")
        return json.loads(text, object_pairs_hook=_unique_object)
    except ValidationError:
        raise
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValidationError("Response is not valid JSON") from error


def canonical_json(value: object) -> bytes:
    try:
        return json.dumps(
            value,
            ensure_ascii=False,
            separators=(",", ":"),
            allow_nan=False,
        ).encode("utf-8")
    except (TypeError, ValueError) as error:
        raise ValidationError("Request is not JSON serializable") from error


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValidationError("Response contains duplicate object keys")
        result[key] = value
    return result


def validate_idempotency_key(value: str) -> str:
    if IDEMPOTENCY_KEY.fullmatch(value) is None:
        raise ValidationError("Invalid idempotency key")
    return value


def validate_uuid(value: str) -> str:
    try:
        parsed = UUID(value)
    except (ValueError, AttributeError) as error:
        raise ValidationError("Invalid resource identifier") from error
    if str(parsed) != value.lower():
        raise ValidationError("Invalid resource identifier")
    return value


def validate_authorization_request(value: dict[str, Any]) -> dict[str, Any]:
    _strict_keys(
        value,
        {"action", "approvalContext", "attributes", "resourceType", "schemaVersion", "tool"},
        {"action", "schemaVersion", "tool"},
    )
    if (
        value["schemaVersion"] != 1
        or not _identifier(value["action"])
        or not _identifier(value["tool"])
    ):
        raise ValidationError("Invalid authorization request")
    resource = value.get("resourceType")
    if resource is not None and not _identifier(resource):
        raise ValidationError("Invalid authorization request")
    for optional in ("attributes", "approvalContext"):
        found = value.get(optional)
        if found is not None and not isinstance(found, dict):
            raise ValidationError("Invalid authorization request")
    attributes = value.get("attributes")
    if attributes is not None and (
        not _safe_json_tree(attributes) or len(canonical_json(attributes)) > 16 * 1024
    ):
        raise ValidationError("Invalid authorization request")
    context = value.get("approvalContext")
    if context is not None and not _bounded_scalar_object(context):
        raise ValidationError("Invalid authorization request")
    return value


def validate_execution_start_request(value: dict[str, Any]) -> dict[str, Any]:
    _strict_keys(
        value,
        {"authorizationDecisionId", "externalReference", "schemaVersion"},
        {"authorizationDecisionId", "schemaVersion"},
    )
    validate_uuid(_string(value["authorizationDecisionId"]))
    if value["schemaVersion"] != 1:
        raise ValidationError("Invalid execution start request")
    reference = value.get("externalReference")
    if reference is not None and (not isinstance(reference, str) or not 1 <= len(reference) <= 128):
        raise ValidationError("Invalid execution start request")
    return value


def validate_execution_result_request(value: dict[str, Any]) -> dict[str, Any]:
    _strict_keys(
        value,
        {"outcome", "resultCode", "resultMetadata", "schemaVersion"},
        {"outcome", "schemaVersion"},
    )
    if value["schemaVersion"] != 1 or value["outcome"] not in {"succeeded", "failed"}:
        raise ValidationError("Invalid execution result request")
    code = value.get("resultCode")
    if code is not None and (not isinstance(code, str) or RESULT_CODE.fullmatch(code) is None):
        raise ValidationError("Invalid execution result request")
    metadata = value.get("resultMetadata")
    if metadata is not None and not _bounded_scalar_object(metadata):
        raise ValidationError("Invalid execution result request")
    return value


def _schema_version_one(value: dict[str, Any]) -> bool:
    return type(value.get("schemaVersion")) is int and value["schemaVersion"] == 1


def validate_execution_authorization_issue_request(value: dict[str, Any]) -> dict[str, Any]:
    _strict_keys(
        value,
        {"authorizationDecisionId", "externalReference", "schemaVersion"},
        {"authorizationDecisionId", "schemaVersion"},
    )
    validate_uuid(_string(value["authorizationDecisionId"]))
    if not _schema_version_one(value):
        raise ValidationError("Invalid execution authorization issue request")
    reference = value.get("externalReference")
    if reference is not None and (not isinstance(reference, str) or not 1 <= len(reference) <= 128):
        raise ValidationError("Invalid execution authorization issue request")
    return value


def validate_execution_authorization_redeem_request(value: dict[str, Any]) -> dict[str, Any]:
    _strict_keys(
        value,
        {
            "action",
            "approvalContext",
            "attributes",
            "reference",
            "resourceType",
            "schemaVersion",
            "tool",
        },
        {"action", "attributes", "reference", "schemaVersion", "tool"},
    )
    if (
        not _schema_version_one(value)
        or not _identifier(value["action"])
        or not _identifier(value["tool"])
        or not isinstance(value["reference"], str)
        or EXECUTION_REFERENCE.fullmatch(value["reference"]) is None
        or not isinstance(value["attributes"], dict)
    ):
        raise ValidationError("Invalid execution authorization redeem request")
    resource = value.get("resourceType")
    if resource is not None and not _identifier(resource):
        raise ValidationError("Invalid execution authorization redeem request")
    attributes = value["attributes"]
    if not _safe_json_tree(attributes) or len(canonical_json(attributes)) > 16 * 1024:
        raise ValidationError("Invalid execution authorization redeem request")
    context = value.get("approvalContext")
    if context is not None and not _bounded_scalar_object(context):
        raise ValidationError("Invalid execution authorization redeem request")
    return value


def validate_execution_authorization_complete_request(value: dict[str, Any]) -> dict[str, Any]:
    _strict_keys(
        value,
        {"outcome", "resultCode", "resultMetadata", "schemaVersion"},
        {"outcome", "schemaVersion"},
    )
    if not _schema_version_one(value) or value["outcome"] not in {"succeeded", "failed"}:
        raise ValidationError("Invalid execution authorization complete request")
    code = value.get("resultCode")
    if code is not None and (not isinstance(code, str) or RESULT_CODE.fullmatch(code) is None):
        raise ValidationError("Invalid execution authorization complete request")
    metadata = value.get("resultMetadata")
    if metadata is not None and not _bounded_scalar_object(metadata):
        raise ValidationError("Invalid execution authorization complete request")
    return value


def validate_response(
    value: Any, version: int | None, required: set[str], allowed: set[str]
) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValidationError("Bastion returned an invalid response")
    if version is not None and value.get("schemaVersion") != version:
        raise UnsupportedSchemaVersionError("Unsupported Bastion response schema version")
    _strict_keys(value, allowed, required)
    return value


def validate_scalar(value: Any) -> bool:
    return (
        value is None
        or isinstance(value, (str, bool))
        or (
            isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
        )
    )


def _strict_keys(value: dict[str, Any], allowed: set[str], required: set[str]) -> None:
    if not required.issubset(value) or not set(value).issubset(allowed):
        raise ValidationError("Invalid request or response shape")


def _identifier(value: Any) -> bool:
    return isinstance(value, str) and IDENTIFIER.fullmatch(value) is not None


def _string(value: Any) -> str:
    if not isinstance(value, str):
        raise ValidationError("Invalid resource identifier")
    return value


def _bounded_scalar_object(value: Any) -> bool:
    return (
        isinstance(value, dict)
        and len(value) <= 16
        and len(canonical_json(value)) <= 4 * 1024
        and all(
            isinstance(key, str)
            and 1 <= len(key) <= 64
            and key not in DANGEROUS_KEYS
            and validate_scalar(item)
            and (not isinstance(item, str) or len(item) <= 1024)
            and (
                not isinstance(item, (int, float))
                or isinstance(item, bool)
                or (-(2**53 - 1) <= item <= 2**53 - 1)
            )
            for key, item in value.items()
        )
    )


def _safe_json_tree(value: Any) -> bool:
    properties = 0
    ancestors: set[int] = set()

    def visit(item: Any, depth: int) -> bool:
        nonlocal properties
        if item is None or isinstance(item, bool):
            return True
        if isinstance(item, str):
            return len(item) <= 1024
        if isinstance(item, float):
            return math.isfinite(item) and item.is_integer() and -(2**53 - 1) <= item <= 2**53 - 1
        if isinstance(item, int):
            return -(2**53 - 1) <= item <= 2**53 - 1
        if depth > 8 or not isinstance(item, (dict, list)) or id(item) in ancestors:
            return False
        ancestors.add(id(item))
        try:
            if isinstance(item, list):
                return len(item) <= 32 and all(visit(child, depth + 1) for child in item)
            for key, child in item.items():
                properties += 1
                if (
                    not isinstance(key, str)
                    or len(key) > 64
                    or key in DANGEROUS_KEYS
                    or properties > 128
                    or not visit(child, depth + 1)
                ):
                    return False
            return True
        finally:
            ancestors.remove(id(item))

    return visit(value, 0)


def is_safe_attributes(value: Any) -> bool:
    """TS `attributes` schema: isSafeJsonTree + encoded size <= 16 KiB."""
    if not isinstance(value, dict) or not _safe_json_tree(value):
        return False
    try:
        return len(canonical_json(value)) <= 16 * 1024
    except ValidationError:
        return False


def is_bounded_scalar_object(value: Any) -> bool:
    """TS `boundedScalarRecord`: dangerous keys/keys/length bounded; jsonScalar
    numbers are finite within safe range (fractions allowed, unlike attributes)."""
    try:
        return _bounded_scalar_object(value)
    except ValidationError:
        return False
