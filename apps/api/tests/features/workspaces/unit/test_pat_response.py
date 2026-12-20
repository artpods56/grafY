"""Only the explicit issue route may disclose a PAT, even in nested responses."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from grafy_api.features.workspaces.schemas import PersonalAccessTokenCreatedResponse
from pydantic import TypeAdapter


def test_pat_response_redacts_the_credential_outside_the_issue_route() -> None:
    raw_token = "test-only-private-value"
    now = datetime(2026, 1, 1, tzinfo=UTC)
    # Supply plaintext so the application's schema owns the redaction policy.
    created = PersonalAccessTokenCreatedResponse.model_validate(
        {
            "id": UUID(int=1),
            "public_prefix": "test-only",
            "workspace_id": UUID(int=2),
            "label": "read-only",
            "scopes": ["view_project"],
            "created_at": now,
            "expires_at": now + timedelta(hours=1),
            "last_used_at": None,
            "revoked_at": None,
            "token": raw_token,
        }
    )

    as_repr = repr(created)
    as_dict = str(dict(created))
    as_model = str(created.model_dump())
    as_json = created.model_dump_json()
    standalone = TypeAdapter(PersonalAccessTokenCreatedResponse).dump_json(created)
    nested = TypeAdapter(list[PersonalAccessTokenCreatedResponse]).dump_json([created])
    redacted = created.model_dump_json(exclude={"label"})

    assert created.token.get_secret_value() == raw_token
    assert raw_token not in as_repr
    assert raw_token not in as_dict
    assert raw_token not in as_model
    assert raw_token not in as_json
    assert raw_token.encode() not in standalone
    assert raw_token.encode() not in nested
    assert raw_token not in redacted
    assert '"label"' not in redacted
