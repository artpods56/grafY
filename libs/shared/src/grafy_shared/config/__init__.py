"""Deployment configuration sections.

Every module here is a ``BaseSettings`` that reads one slice of the operator-facing
``GRAFY_*`` environment. This package is a **leaf**: it converts environment variables
into typed values and derives values from them alone. It never imports runtime,
service, or rendering code, which is what lets every layer import its own
configuration. See ``docs/adr/0011-shared-configuration-is-a-leaf-package.md``.
"""

from grafy_shared.config.app import AppConfig
from grafy_shared.config.auth import AuthConfig
from grafy_shared.config.catalog import CatalogConfig
from grafy_shared.config.code_execution import (
    CodeExecutionConfig,
    CodeExecutionEnvironmentConfig,
)
from grafy_shared.config.egress import EgressConfig
from grafy_shared.config.execution import ExecutionConfig
from grafy_shared.config.feedback import FeedbackConfig
from grafy_shared.config.keys import KeysConfig
from grafy_shared.config.observability import ObservabilityConfig
from grafy_shared.config.provider_cache import ProviderCacheConfig
from grafy_shared.config.providers import ProviderSecretsConfig
from grafy_shared.config.realtime import RealtimeConfig
from grafy_shared.config.storage import StorageConfig
from grafy_shared.config.tiler import TilerConfig
from grafy_shared.config.uploads import (
    STAGED_UPLOAD_DEFAULT_MAX_BYTES,
    STAGED_UPLOAD_HARD_MAX_BYTES,
    UploadConfig,
)

__all__ = [
    "STAGED_UPLOAD_DEFAULT_MAX_BYTES",
    "STAGED_UPLOAD_HARD_MAX_BYTES",
    "AppConfig",
    "AuthConfig",
    "CatalogConfig",
    "CodeExecutionConfig",
    "CodeExecutionEnvironmentConfig",
    "EgressConfig",
    "ExecutionConfig",
    "FeedbackConfig",
    "KeysConfig",
    "ObservabilityConfig",
    "ProviderCacheConfig",
    "ProviderSecretsConfig",
    "RealtimeConfig",
    "StorageConfig",
    "TilerConfig",
    "UploadConfig",
]
