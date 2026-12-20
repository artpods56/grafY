# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from grafy_client._endpoints.admin import AdminEndpoints
from grafy_client._endpoints.agents import AgentsEndpoints
from grafy_client._endpoints.artifacts import ArtifactsEndpoints
from grafy_client._endpoints.auth import AuthEndpoints
from grafy_client._endpoints.catalog import CatalogEndpoints
from grafy_client._endpoints.credentials import CredentialsEndpoints
from grafy_client._endpoints.feedback import FeedbackEndpoints
from grafy_client._endpoints.library import LibraryEndpoints
from grafy_client._endpoints.node_secrets import NodeSecretsEndpoints
from grafy_client._endpoints.projects import ProjectsEndpoints
from grafy_client._endpoints.renders import RendersEndpoints
from grafy_client._endpoints.reviews import ReviewsEndpoints
from grafy_client._endpoints.runs import RunsEndpoints
from grafy_client._endpoints.uploads import UploadsEndpoints
from grafy_client._endpoints.view_sessions import ViewSessionsEndpoints
from grafy_client._endpoints.workspaces import WorkspacesEndpoints
from grafy_client.transport import HttpTransport


class Resources:
    def __init__(self, transport: HttpTransport) -> None:
        self.admin = AdminEndpoints(transport)
        self.agents = AgentsEndpoints(transport)
        self.artifacts = ArtifactsEndpoints(transport)
        self.auth = AuthEndpoints(transport)
        self.catalog = CatalogEndpoints(transport)
        self.credentials = CredentialsEndpoints(transport)
        self.feedback = FeedbackEndpoints(transport)
        self.library = LibraryEndpoints(transport)
        self.node_secrets = NodeSecretsEndpoints(transport)
        self.projects = ProjectsEndpoints(transport)
        self.renders = RendersEndpoints(transport)
        self.reviews = ReviewsEndpoints(transport)
        self.runs = RunsEndpoints(transport)
        self.uploads = UploadsEndpoints(transport)
        self.view_sessions = ViewSessionsEndpoints(transport)
        self.workspaces = WorkspacesEndpoints(transport)
