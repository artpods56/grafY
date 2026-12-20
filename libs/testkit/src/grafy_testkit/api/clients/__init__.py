"""Typed HTTP clients for exercising the Grafy ``/v1`` API from tests."""

from grafy_testkit.api.clients.artifacts import ArtifactsApi
from grafy_testkit.api.clients.auth import AuthApi
from grafy_testkit.api.clients.base import GrafyApi
from grafy_testkit.api.clients.catalog import CatalogApi
from grafy_testkit.api.clients.node_secrets import NodeSecretsApi
from grafy_testkit.api.clients.projects import (
    ProjectBrowserApi,
    ProjectFoldersApi,
    ProjectsApi,
)
from grafy_testkit.api.clients.uploads import UploadsApi
from grafy_testkit.api.clients.workspaces import WorkspaceApi, WorkspacesApi

__all__ = [
    "ArtifactsApi",
    "AuthApi",
    "CatalogApi",
    "GrafyApi",
    "NodeSecretsApi",
    "ProjectBrowserApi",
    "ProjectFoldersApi",
    "ProjectsApi",
    "UploadsApi",
    "WorkspaceApi",
    "WorkspacesApi",
]
