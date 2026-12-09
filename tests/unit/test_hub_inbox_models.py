from datetime import UTC, datetime

import pytest
from pydantic import ValidationError

from plural.protocol.hub import (
    InboxAction,
    InboxItem,
    InboxItemCreate,
    InboxKind,
    InboxState,
    InboxVerb,
)

NOW = datetime(2026, 12, 6, tzinfo=UTC)


def _create(**more: object) -> dict[str, object]:
    return {
        "organization_id": "org_a1",
        "to_account": "acc_b2",
        "kind": "ask",
        "text": "how does your account handler work?",
        **more,
    }


def test_a_sender_cannot_name_themselves() -> None:
    with pytest.raises(ValidationError):
        InboxItemCreate.model_validate(_create(from_account="acc_x9"))


def test_an_item_is_text_and_a_few_references() -> None:
    made = InboxItemCreate.model_validate(
        _create(attachments=[{"type": "quote", "text": "def handler(): ...", "source": "app.py"}])
    )
    assert made.kind is InboxKind.ASK
    with pytest.raises(ValidationError):
        InboxItemCreate.model_validate(_create(attachments=[{"type": "log", "text": "x"}]))
    with pytest.raises(ValidationError):
        InboxItemCreate.model_validate(_create(attachments=[{"type": "quote", "text": "x"}] * 9))
    with pytest.raises(ValidationError):
        InboxItemCreate.model_validate(_create(text="x" * 8_001))
    with pytest.raises(ValidationError):
        InboxItemCreate.model_validate(
            _create(attachments=[{"type": "quote", "text": "x" * 4_001}])
        )


@pytest.mark.parametrize(
    "body",
    [
        {"verb": "snooze"},
        {"verb": "answer"},
        {"verb": "pass_on"},
        {"verb": "seen", "text": "hello"},
        {"verb": "accept", "pass_to_account": "acc_c3"},
        {"verb": "decline", "snooze_until": "2026-12-07T00:00:00Z"},
    ],
)
def test_an_action_must_fit_its_verb(body: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        InboxAction.model_validate(body)


def test_the_actions_that_fit() -> None:
    for body in (
        {"verb": "seen"},
        {"verb": "accept"},
        {"verb": "withdraw"},
        {"verb": "decline", "text": "busy"},
        {"verb": "snooze", "snooze_until": "2026-12-07T00:00:00Z"},
        {"verb": "answer", "text": "see the auth module"},
        {"verb": "pass_on", "pass_to_account": "acc_c3"},
    ):
        assert InboxAction.model_validate(body).verb in InboxVerb


def test_an_item_reads_back() -> None:
    item = InboxItem.model_validate(
        {
            "id": "itm_1",
            "organization_id": "org_a1",
            "from_account": "acc_a1",
            "to_account": "acc_b2",
            "kind": "task",
            "text": "please review",
            "attachments": [{"type": "branch", "repo": "plural", "branch": "fix/x"}],
            "state": "new",
            "created_at": NOW,
            "updated_at": NOW,
        }
    )
    assert item.state is InboxState.NEW
    assert item.attachments[0].type == "branch"
