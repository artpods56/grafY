"""Dynamic choices for one node config field, resolved against the live canvas.

The node family decides what a field's choices are. This owner only decides who
may ask, hands the provider the node's own config and secrets over the same
egress-pinned client a credential check uses, and keeps a secret out of whatever
comes back.
"""

from dataclasses import replace
from uuid import UUID

from grafy_core.nodes.field_options import (
    FieldOption,
    FieldOptionsContext,
    FieldOptionsResult,
    FieldOptionsStatus,
)

from grafy_api.features.node_fields.contracts import (
    NodeFieldCredentialProvider,
    NodeFieldSecretResolver,
)

UNSUPPORTED_MESSAGE = "This field does not provide dynamic options."


def unsupported_field_options() -> FieldOptionsResult:
    return FieldOptionsResult(
        status=FieldOptionsStatus.UNSUPPORTED, message=UNSUPPORTED_MESSAGE
    )


class NodeFieldOptionsService:
    """Answers "what could this field hold?" for one saved node."""

    def __init__(
        self,
        *,
        node_secrets: NodeFieldSecretResolver,
        credentials: NodeFieldCredentialProvider,
        python_environments: tuple[FieldOption, ...] = (),
    ) -> None:
        self._node_secrets = node_secrets
        self._credentials = credentials
        self._python_environments = python_environments

    async def resolve_field_options(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        node_id: str,
        field_name: str,
        actor_user_id: UUID,
        include_all: bool = False,
    ) -> FieldOptionsResult:
        bundle = await self._node_secrets.resolve_node_secrets(
            workspace_id=workspace_id,
            project_id=project_id,
            node_id=node_id,
        )
        registration = bundle.registration
        provider = (
            None if registration is None else registration.field_options.get(field_name)
        )
        if provider is None:
            return unsupported_field_options()

        if not include_all:
            filters = [
                values
                for credential in bundle.shared_credentials.values()
                if (
                    values := self._credentials.field_option_filters(credential).get(
                        field_name
                    )
                )
                is not None
            ]
            if len(filters) == 1:
                options = tuple(FieldOption(value) for value in filters[0])
                return FieldOptionsResult(
                    status=FieldOptionsStatus.OK,
                    options=options,
                    total_count=len(options),
                    curated=True,
                )

        async def configured(context: FieldOptionsContext) -> FieldOptionsResult:
            return await provider(
                replace(context, python_environments=self._python_environments)
            )

        return await self._credentials.list_provider_field_options(
            provider=configured,
            config=bundle.config,
            secrets=bundle.secrets,
            actor_user_id=actor_user_id,
        )
