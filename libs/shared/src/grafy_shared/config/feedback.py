"""The private GitHub repository operators file feedback reports into.

Reports carry screenshots of a user's screen, so the tracker must be private:
an agent reads the issues there, and the public must not. Both variables are
set or neither is, which is what keeps a half-configured deployment from
dialing GitHub with no credentials.
"""

from typing import ClassVar, Self

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from grafy_shared.config.base import SECTION_SETTINGS


class FeedbackConfig(BaseSettings):
    model_config: ClassVar[SettingsConfigDict] = {
        **SECTION_SETTINGS,
        "env_ignore_empty": True,
    }

    feedback_github_repository: str | None = Field(
        default=None, pattern=r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$"
    )
    feedback_github_token: SecretStr | None = None

    @model_validator(mode="after")
    def _require_both_or_neither(self) -> Self:
        token = self.feedback_github_token
        token_set = token is not None and token.get_secret_value() != ""
        if (self.feedback_github_repository is not None) != token_set:
            raise ValueError(
                "GRAFY_FEEDBACK_GITHUB_REPOSITORY and GRAFY_FEEDBACK_GITHUB_TOKEN "
                "must be set together"
            )
        return self
