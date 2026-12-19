from datetime import datetime
from typing import cast, override
from uuid import UUID

from grafy_core.domain.security_audit import SecurityAuditEvent
from grafy_core.ports.identity import (
    SecurityAuditRepositoryPort,
)
from sqlalchemy import (
    delete,
    select,
)
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession

from grafy_persistence import schema


class SqlSecurityAuditRepository(SecurityAuditRepositoryPort):
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    @override
    async def add(self, event: SecurityAuditEvent) -> None:
        self._session.add(event)

    @override
    async def list_for_workspace(
        self,
        workspace_id: UUID,
        *,
        limit: int,
    ) -> list[SecurityAuditEvent]:
        if limit < 1:
            raise ValueError("Security audit event limit must be positive")
        result = await self._session.scalars(
            select(SecurityAuditEvent)
            .where(schema.security_audit_events.c.workspace_id == workspace_id)
            .order_by(schema.security_audit_events.c.occurred_at.desc())
            .limit(limit)
        )
        return list(result)

    @override
    async def delete_before(self, occurred_before: datetime) -> int:
        result = cast(
            CursorResult[tuple[object, ...]],
            await self._session.execute(
                delete(schema.security_audit_events).where(
                    schema.security_audit_events.c.occurred_at < occurred_before
                )
            ),
        )
        return result.rowcount
