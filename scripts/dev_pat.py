"""Mint a personal Workspace PAT for the local dev-login user."""

import argparse
import asyncio
from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
import sys
from urllib.parse import urlsplit

from pydantic import ValidationError
from pydantic_settings import SettingsError
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError, SQLAlchemyError

from grafy_api.features.auth.dev_login import DEV_LOGIN_DEFAULT_USER, DEV_LOGIN_ISSUER
from grafy_api.features.auth.sessions import issue_personal_access_token
from grafy_core.application.identity import IdentityService
from grafy_core.domain.errors import GrafyCoreError
from grafy_core.domain.identity import (
    PAT_ALLOWED_CAPABILITIES,
    ActorContext,
    WorkspaceCapability,
)
from grafy_persistence.database import create_database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig, AuthConfig


LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


class DevPatError(RuntimeError):
    pass


def is_loopback_origin(value: str) -> bool:
    try:
        url = urlsplit(value)
        port = url.port
    except ValueError:
        return False
    return (
        url.scheme == "http"
        and url.hostname in LOOPBACK_HOSTS
        and url.username is None
        and (port is None or port > 0)
        and url.path.rstrip("/") == ""
        and not url.query
        and not url.fragment
    )


def dev_database_url(app: AppConfig, auth: AuthConfig) -> str:
    """The local SQLite database, once the settings prove this is a dev setup."""

    if app.environment != "development":
        raise DevPatError("GRAFY_ENVIRONMENT must be development")
    if not is_loopback_origin(app.public_origin):
        raise DevPatError("GRAFY_PUBLIC_ORIGIN must be a loopback HTTP origin")
    if not auth.auth_dev_login:
        raise DevPatError("GRAFY_AUTH_DEV_LOGIN must be true")

    try:
        url = make_url(app.resolved_database_url)
    except (ArgumentError, ValueError):
        raise DevPatError("GRAFY_DATABASE_URL must be a local SQLite file") from None

    database = url.database
    if (
        url.drivername != "sqlite+aiosqlite"
        or url.host is not None
        or url.username is not None
        or url.password is not None
        or url.port is not None
        or url.query
        or not database
        or database.startswith(("file:", "//", "\\"))
        or database == ":memory:"
    ):
        raise DevPatError("GRAFY_DATABASE_URL must be a local SQLite file")
    path = Path(database).resolve()
    if "?" in str(path):
        raise DevPatError("GRAFY_DATABASE_URL must be a plain SQLite file path")
    if not path.is_relative_to(app.workspace.resolve()):
        raise DevPatError("The SQLite file must be inside GRAFY_WORKSPACE")
    if not path.is_file():
        raise DevPatError("Local SQLite database is missing. Start Grafy and sign in.")
    return f"sqlite+aiosqlite:///{path}"


async def mint(
    database_url: str,
    *,
    name: str,
    scopes: tuple[WorkspaceCapability, ...],
    expires_at: datetime,
) -> tuple[str, str]:
    database = create_database(database_url)

    def uow_factory() -> SqlAlchemyUnitOfWork:
        return SqlAlchemyUnitOfWork(database.sessions, cleanups=database.cleanups)

    try:
        async with uow_factory() as uow:
            identity = await uow.identity.get_oidc_identity(
                issuer=DEV_LOGIN_ISSUER, subject=DEV_LOGIN_DEFAULT_USER
            )
            if identity is None:
                raise DevPatError("The dev user is missing. Sign in to Grafy first.")
            workspace = await uow.identity.get_personal_workspace(identity.user_id)
            if workspace is None:
                raise DevPatError(
                    "The dev user has no personal Workspace. Sign in to Grafy first."
                )

        token, raw_token = issue_personal_access_token(
            user_id=identity.user_id,
            workspace_id=workspace.id,
            label=name,
            scopes=scopes,
            expires_at=expires_at,
        )
        await IdentityService(uow_factory).create_personal_access_token(
            actor=ActorContext(
                user_id=identity.user_id, credential_reference="dev-pat"
            ),
            token=token,
        )
        return raw_token, str(workspace.id)
    finally:
        await database.dispose()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--json", action="store_true", help="Include Workspace ID in JSON"
    )
    parser.add_argument("--name", default="Local development", help="Label in Grafy")
    parser.add_argument(
        "--expires-days", type=int, default=1, help="Lifetime in days (default: 1)"
    )
    parser.add_argument(
        "--scope",
        action="append",
        type=WorkspaceCapability,
        choices=sorted(PAT_ALLOWED_CAPABILITIES),
        help="Repeat to grant multiple capabilities (default: view_project)",
    )
    args = parser.parse_args(argv)
    name: str = args.name.strip()
    days: int = args.expires_days
    scopes: tuple[WorkspaceCapability, ...] = tuple(
        dict.fromkeys(args.scope or [WorkspaceCapability.VIEW_PROJECT])
    )

    try:
        app = AppConfig()
        auth = AuthConfig()
        database_url = dev_database_url(app, auth)
        if not 1 <= len(name) <= 160:
            raise DevPatError("--name must contain 1 to 160 characters")
        now = datetime.now(UTC)
        max_days = min(
            auth.personal_access_token_max_lifetime_seconds // 86400,
            (datetime.max.replace(tzinfo=UTC) - now).days,
        )
        if not 0 < days <= max_days:
            raise DevPatError(
                "--expires-days must be positive and within the configured PAT lifetime"
            )
        expires_at = now + timedelta(days=days)
        token, workspace_id = asyncio.run(
            mint(database_url, name=name, scopes=scopes, expires_at=expires_at)
        )
    except DevPatError as exc:
        print(f"dev-pat: {exc}", file=sys.stderr)
        return 1
    except (ValidationError, SettingsError, OSError):
        print("dev-pat: Could not read local Grafy configuration", file=sys.stderr)
        return 1
    except SQLAlchemyError:
        print(
            "dev-pat: Could not use the local database. Check that migrations are current.",
            file=sys.stderr,
        )
        return 1
    except GrafyCoreError:
        print(
            "dev-pat: The dev user is inactive or cannot grant the requested scopes",
            file=sys.stderr,
        )
        return 1

    print(
        json.dumps({"token": token, "workspace_id": workspace_id})
        if args.json
        else token
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
