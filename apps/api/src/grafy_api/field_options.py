"""Dynamic choices for one node config field, resolved against the live Graph.

The node family decides what a field's choices are. This owner only decides who
may ask, hands the provider the node's own config and secrets over the same
egress-pinned client a credential check uses, and keeps a secret out of whatever
comes back.
"""

from uuid import UUID

from grafy_core.egress import EgressRejectedError
from grafy_core.field_options import (
    FieldOptionsContext,
    FieldOptionsResult,
    FieldOptionsStatus,
    redact_secrets,
)

from grafy_api.credentials import CredentialService
from grafy_api.node_secrets import NodeSecretService

UNSUPPORTED_MESSAGE = "This field does not provide dynamic options."
UNREACHABLE_MESSAGE = "Could not reach the provider for this field."
EGRESS_BLOCKED_MESSAGE = "Endpoint is blocked by deployment egress policy."


def unsupported_field_options() -> FieldOptionsResult:
    return FieldOptionsResult(
        status=FieldOptionsStatus.UNSUPPORTED, message=UNSUPPORTED_MESSAGE
    )


class NodeFieldOptionsService:
    """Answers "what could this field hold?" for one saved node."""

    def __init__(
        self,
        *,
        node_secrets: NodeSecretService,
        credentials: CredentialService,
    ) -> None:
        self._node_secrets = node_secrets
        self._credentials = credentials

    async def resolve_field_options(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        field_name: str,
        actor_user_id: UUID,
    ) -> FieldOptionsResult:
        # One listing is one outbound call, so it spends the same budget the
        # vault gives a credential check.
        self._credentials.check_verify_rate(actor_user_id)
        bundle = await self._node_secrets.resolve_node_secrets(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
        )
        registration = bundle.registration
        provider = (
            None if registration is None else registration.field_options.get(field_name)
        )
        if provider is None:
            return unsupported_field_options()

        raw_secrets = [
            resolved.value.get_secret_value() for resolved in bundle.secrets.values()
        ]
        try:
            async with self._credentials.create_egress_http_client() as client:
                result = await provider(
                    FieldOptionsContext(
                        config=bundle.config,
                        secrets=bundle.secrets,
                        http_client=client,
                    )
                )
        except EgressRejectedError:
            return FieldOptionsResult(
                status=FieldOptionsStatus.EGRESS_BLOCKED,
                message=EGRESS_BLOCKED_MESSAGE,
            )
        except Exception:
            # Provider clients embed the request, and the credentials in it, in
            # what they raise.
            return FieldOptionsResult(
                status=FieldOptionsStatus.UNREACHABLE, message=UNREACHABLE_MESSAGE
            )
        return redact_secrets(result, raw_secrets)
