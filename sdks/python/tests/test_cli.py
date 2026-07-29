from __future__ import annotations

import pytest

from bastion_agent.cli import _parser


def test_cli_has_no_credential_argument() -> None:
    parser = _parser()
    with pytest.raises(SystemExit):
        parser.parse_args(["--credential", "secret", "whoami"])


def test_cli_commands_are_registered() -> None:
    assert _parser().parse_args(["whoami"]).command == "whoami"
    assert _parser().parse_args(["approval-status", "id"]).command == "approval-status"
