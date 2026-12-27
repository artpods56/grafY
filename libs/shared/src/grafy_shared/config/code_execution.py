"""Operator-owned allowlist for isolated Python execution."""

from pathlib import Path
from typing import Annotated, ClassVar, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from grafy_shared.config.base import SECTION_SETTINGS


class CodeExecutionEnvironmentConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, allow_inf_nan=False)

    image: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9._:/@-]*$")
    title: str = Field(min_length=1, max_length=255)
    python_version: str = "3.12"
    packages: tuple[str, ...] = ()
    max_memory_mb: int = Field(default=2048, ge=6)
    max_cpus: float = Field(default=1.0, ge=0.01)
    max_pids: int = Field(default=64, ge=1)
    max_timeout_seconds: int = Field(default=300, ge=1)
    max_output_bytes: int = Field(default=128 * 1024 * 1024, ge=1)
    max_log_bytes: int = Field(default=64 * 1024, ge=0)
    tmpfs_mb: int = Field(default=512, ge=1)


class CodeExecutionConfig(BaseSettings):
    model_config: ClassVar[SettingsConfigDict] = SECTION_SETTINGS

    code_execution_enabled: bool = False
    code_execution_docker_binary: str = Field(default="docker", min_length=1)
    code_execution_staging_dir: Path | None = None
    code_execution_staging_host_dir: Path | None = None
    code_execution_environments: dict[
        Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,62}$")],
        CodeExecutionEnvironmentConfig,
    ] = {
        "data-science": CodeExecutionEnvironmentConfig(
            image="grafy-python-data-science:local",
            title="Data Science (Python 3.12)",
            packages=(
                "polars",
                "pandas",
                "pyarrow",
                "rapidfuzz",
                "pillow",
                "duckdb",
                "matplotlib",
            ),
        )
    }

    @model_validator(mode="after")
    def validate_staging_dirs(self) -> Self:
        if (
            self.code_execution_staging_host_dir is not None
            and self.code_execution_staging_dir is None
        ):
            raise ValueError(
                "GRAFY_CODE_EXECUTION_STAGING_HOST_DIR requires GRAFY_CODE_EXECUTION_STAGING_DIR"
            )
        for name, path in (
            ("GRAFY_CODE_EXECUTION_STAGING_DIR", self.code_execution_staging_dir),
            (
                "GRAFY_CODE_EXECUTION_STAGING_HOST_DIR",
                self.code_execution_staging_host_dir,
            ),
        ):
            if path is not None and (not path.is_absolute() or "," in str(path)):
                raise ValueError(f"{name} must be an absolute path without commas")
        return self
