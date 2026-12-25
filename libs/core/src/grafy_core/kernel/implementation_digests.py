"""Deployment inputs to the Project kernel's implementation fingerprints."""

from typing import Final, Protocol

from grafy_core.domain.graph_documents import CanvasNode

#: Bump the deployment-wide epoch by hand to invalidate every stored result.
EXECUTION_EPOCH: Final[str] = "1"


class ImplementationDigests(Protocol):
    """The kernel reads opaque digests supplied by the deployment."""

    def implementation_digest(self, node: CanvasNode) -> str: ...
