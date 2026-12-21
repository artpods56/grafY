"""Domain errors raised by the node secrets feature."""

from grafy_core.domain.errors import FailureKind, FailureSpec, GrafyCoreError


class NodeSecretDeclarationError(GrafyCoreError):
    failure_spec = FailureSpec(
        code="node_secret.declaration_not_found",
        kind=FailureKind.NOT_FOUND,
        public_message="Node secret declaration not found",
    )

    @property
    def public_message(self) -> str:
        return str(self)
