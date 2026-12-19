import asyncio
from typing import Literal

from fastapi import HTTPException, Request
from pydantic import BaseModel

from grafy_api.shared.app_state import get_resources


class HealthResponse(BaseModel):
    status: Literal["ok"]


def health() -> HealthResponse:
    return HealthResponse(status="ok")


async def readiness(request: Request) -> HealthResponse:
    try:
        async with asyncio.timeout(3.0):
            await get_resources(request.app).check_database()
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail="Service unavailable",
        ) from exc

    return HealthResponse(status="ok")
